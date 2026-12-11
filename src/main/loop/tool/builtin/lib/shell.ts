import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { randomBytes } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { IPty } from 'node-pty'
import type { ShellSpec } from './shellSpec'
import { buildShellEnv, killPtyTree, resolveShell, taskkillTree } from './shellSpec'
import { createPaths, type WorkspacePaths } from './paths'
import { guardShellCommand } from './guard'
import { readTerminalGroups, type TerminalGroupInfo } from './processSources'
import { terminalRegistry, type RegistrySession } from '../../../../terminal/session'
import { resolveTerminalTarget, type TerminalTarget } from './terminalTarget'
import { systemPath } from '../../../mcp/env'
import type {
  ProcessInfo,
  ProcessKillRequest,
  ProcessNode,
  ProcessOrigin,
  ProcessTree
} from '../../../../../shared/processManager'

/**
 * shell_exec 的语义对齐 CodeBuddy/WorkBuddy 的 Bash 工具：
 * - 默认就是一个真终端（pty），模型没有 tty 参数可选；pty 加载不到才自动退回管道
 * - 前台跑，跑过 timeout（毫秒，默认 120s）就自动转成后台任务，不杀进程、不丢状态
 * - 显式 run_in_background 直接起后台任务，拿 task_id 用 bash_output / kill_shell 管理
 * - 不再硬拒 `&` / nohup：引导写在工具描述里，行为上由模型自己负责
 *
 * 会话（ShellSession）与后台任务（BackgroundShell）是两层：
 * 会话只管进程和输出，任务额外记录 id / 状态 / 保留期，供模型事后查询。
 */

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000
/** 后台任务结束后保留多久可读，以及多久扫一次过期 */
const BACKGROUND_RETENTION_MS = 30 * 60_000
const BACKGROUND_CLEANUP_MS = 60_000
/** 快速前台命令的 AI 页签结束后停留多久自动撤掉：让用户瞥一眼最后一屏输出，随即收起，不留「死页签」 */
const AI_MIRROR_RETENTION_MS = 1_500
/** 同时存活的后台 shell 上限，和 WorkBuddy 保持一致 */
const MAX_BACKGROUND_SHELLS = 6
/** 后台输出只保留尾部，避免 long-running server 把内存吃光 */
const BACKGROUND_TAIL_CHARS = 100_000
/** 后台任务的完整输出边跑边写文件，单文件超过这个大小就停止追加，避免异常命令把磁盘写满 */
const BACKGROUND_SPOOL_MAX_BYTES = 200 * 1024 * 1024
/** bash_output 的 filter 要扫全文时，文件超过这个大小就退回内存窗口，避免一次读几十 MB 卡住主进程 */
const FILTER_FILE_MAX_BYTES = 32 * 1024 * 1024
/** 显式转后台时先抓一小段起步输出，模型才知道命令有没有立刻崩 */
const BACKGROUND_INITIAL_WAIT_MS = 250

/**
 * 内联回给模型的正文字符上限（原 10000 token × 4，改成直接按字符算，中文不再被高估）。
 * 超了就把完整输出落盘到系统临时目录，只回首尾预览 + 文件路径，模型按需 read/grep 续看。
 */
const MAX_INLINE_CHARS = 40_000
/** 落盘目录（放在系统临时目录下，macOS / Windows / Linux 同一套路径 API）。 */
const SPILL_DIR_NAME = 'everycode-shell-output'
/** 落盘文件保留期与目录内份数上限，防止临时目录越积越多。 */
const SPILL_RETENTION_MS = 24 * 60 * 60_000
const SPILL_MAX_FILES = 500
const maxSessions = 64
const minYield = 250
const maxYield = 30_000
const emptyPollFloor = 5_000
const ttyCols = 120
const ttyRows = 30
/** 在已有终端里执行命令时的轮询间隔 / 原始按键的安静判定窗口 */
const TERMINAL_EXEC_POLL_MS = 50
const TERMINAL_RAW_IDLE_MS = 400
/** 单次从终端回放缓冲里读多少字符（注册表缓冲上限 80 万） */
const TERMINAL_EXEC_MAX_READ = 800_000

/**
 * 每个 AI 会话注入的环境标记：所有后代都继承它。
 *
 * pty 的进程组只能覆盖「还在组里」的进程；子进程一旦自己 setsid（或 shell 退出后
 * 被 launchd 收养），就只剩环境变量这条线能认出来源。ps 在 macOS 上对同用户进程
 * 能读到环境（`ps eww`），所以面板可以凭它把游离进程捞回来。
 */
const AI_TAG_ENV = 'EVERYCODE_AI_TAG'
const AI_TAG_PATTERN = /EVERYCODE_AI_TAG=([0-9a-z]+)/

/** 这两类命令前台超时也不转后台：sleep 本来就是等着被杀，转后台没意义 */
const sleepCommands = new Set(['sleep'])

interface ShellSession {
  id: number
  cwdAbs: string
  chunks: string[]
  /** 给后台任务读的滚动尾部输出 */
  recent: string
  /**
   * 输出滚出内存窗口后，全文从这里开始落盘；前台超限预览和后台 bash_output
   * 都靠它拿到真正完整的内容，而非「只剩尾部的那份」。
   */
  spill: BackgroundSpool | null
  exited: boolean
  exitCode: number | null
  tty: boolean
  /** 进程号，给「进程管理器」面板展示与排查用 */
  pid: number
  /** 命令原文与描述，面板按它们列条目 */
  command: string
  description: string
  /** 环境标记，用来认领逃出进程组的后代 */
  tag: string
  startedAt: number
  waiters: Array<() => void>
  write(data: string): void
  kill(): void
  /** 调整 pty 列宽行数；管道模式是空操作 */
  resize(cols: number, rows: number): void
  /** 登记到终端浮窗的镜像 id（仅后台会话）；为空表示不镜像 */
  mirrorId?: string
}

type BackgroundStatus = 'running' | 'completed' | 'failed' | 'killed'
type BackgroundReason = 'explicit' | 'timeout' | 'assistant-budget' | 'internal-abort'

interface BackgroundShell {
  id: string
  session: ShellSession
  command: string
  description: string
  cwdAbs: string
  reason: BackgroundReason
  status: BackgroundStatus
  /** 命令真正开始的时间（含前台等待那段），不是转后台的时间 */
  startedAt: number
  endedAt: number | null
}

interface BackgroundSpool {
  path: string
  bytes: number
  /** 超过单文件上限后停止追加（只影响文件，内存窗口不受影响） */
  capped: boolean
}

const sessions = new Map<number, ShellSession>()
/**
 * 进程组登记表：key 是 pty 子进程的 pid（同时也是 pgid）。
 *
 * sessions 只记录「还活着的会话」，而 `&`、nohup、关页签都会留下「首领已死、子孙还在」
 * 的进程组。要让人在面板上看见这些残留，就得记住自己拉起过哪些组，再用 ps 核对
 * 组里还有没有活人。
 */
const aiGroups = new Map<number, AiGroupMeta>()

interface AiGroupMeta {
  pgid: number
  tag: string
  command: string
  description: string
  cwd: string
  startedAt: number
  taskId: string | null
}
const backgroundShells = new Map<string, BackgroundShell>()
const backgroundBySession = new Map<number, string>()
let backgroundSeq = 0
let cleanupTimer: NodeJS.Timeout | null = null

let ptyModule: typeof import('node-pty') | null | undefined
let ptyError = ''

/** node-pty 是原生模块，加载失败不该让整个工具链崩掉：捕获起来转成一句可展示的错误。 */
function loadPty(): typeof import('node-pty') | null {
  if (ptyModule !== undefined) return ptyModule
  try {
    // 主进程产物是 CJS，这里必须动态 require：顶层 import 失败会连累整个应用启动。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ptyModule = require('node-pty') as typeof import('node-pty')
  } catch (err) {
    ptyModule = null
    ptyError = err instanceof Error ? err.message : String(err)
  }
  return ptyModule
}

function ptyFailureReason(): string {
  const detail = ptyError ? `（${ptyError.split('\n')[0]}）` : ''
  if (process.platform === 'linux') {
    return `node-pty 未编译${detail}。Linux 上没有预编译包，需要 python3、make、g++ 先跑一次 npm rebuild node-pty`
  }
  return `node-pty 加载失败${detail}`
}

/**
 * SSH 连接桥（main/ssh/bridge）的惰性加载。
 *
 * ssh/bridge 会引入 electron（凭据解密用 safeStorage），而 shell.ts 在单测里被
 * ts.transpileModule 直接加载、不 stub electron——顶层 import 会让所有终端测试
 * 直接崩。所以和 node-pty 一样在用到时才 require，失败缓存原因。
 */
export interface SshToolSession {
  sessionId: string
  profile: { id?: string; name: string; host: string; username: string }
  reused: boolean
}
export interface SshToolServerInfo {
  id: string
  name: string
  host: string
  port: number
  username: string
  hasSecret: boolean
  lastConnectedAt?: number
  session_id?: string
  session_alive: boolean
}
export interface SshToolBridge {
  ensureSshSession(ref: string, cols?: number, rows?: number): Promise<SshToolSession>
  listSshServers(): SshToolServerInfo[]
}
let sshBridge: SshToolBridge | null | undefined
let sshBridgeError = ''
let sshBridgeTest: SshToolBridge | null = null

function loadSshBridge(): SshToolBridge | null {
  if (sshBridgeTest) return sshBridgeTest
  if (sshBridge !== undefined) return sshBridge
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sshBridge = require('../../../../ssh/bridge') as SshToolBridge
  } catch (err) {
    sshBridge = null
    sshBridgeError = err instanceof Error ? err.message : String(err)
  }
  return sshBridge
}

function sshBridgeFailureReason(): string {
  const detail = sshBridgeError ? `（${sshBridgeError.split('\n')[0]}）` : ''
  return `SSH 能力不可用${detail}`
}

/** 测试用：注入 SSH 桥替身，绕开 electron 依赖。传 null 恢复真实加载。 */
export function setSshToolBridgeForTest(bridge: SshToolBridge | null): void {
  sshBridgeTest = bridge
  if (bridge) sshBridge = undefined
}

function envFlag(name: string): boolean {
  const value = (process.env[name] ?? '').trim().toLowerCase()
  return value === '1' || value === 'true'
}

/** 整体关掉后台能力：run_in_background 退化为前台执行，超时照旧杀进程。 */
function backgroundDisabled(): boolean {
  return envFlag('EVERYCODE_SHELL_DISABLE_BACKGROUND_TASKS')
}

/** 只关掉「前台超时自动转后台」，显式 run_in_background 仍然可用。 */
function autoBackgroundDisabled(): boolean {
  return envFlag('EVERYCODE_SHELL_AUTO_BACKGROUND_DISABLED')
}

/**
 * 判断命令超时后能不能转后台。
 * 首词是 sleep（含 `cd x && sleep 30` 这种）就老老实实按超时杀掉。
 */
function isAutoBackgroundAllowed(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed) return true
  const first = trimmed.split(/[\s;&|(){}]+/)[0] ?? ''
  if (first === 'cd') {
    const next = trimmed.match(/(?:&&|;|\|\|)\s*(\S+)/)?.[1]
    return !(next && sleepCommands.has(next))
  }
  return !sleepCommands.has(first)
}

/**
 * server 分支：连接或复用 SSH 服务器，有命令就在该会话里执行。
 *
 * 与 session_id 互斥（new 除外）：session_id 指定的是「已存在的终端」，server
 * 指定的是「按配置连一台服务器」，语义冲突，同时给就报错。
 */
async function runShellExecOnServer(
  raw: Record<string, unknown>,
  serverRef: string
): Promise<string> {
  const sessionIdParam =
    typeof raw.session_id === 'string' ? raw.session_id.trim().toLowerCase() : ''
  if (sessionIdParam && sessionIdParam !== 'new') {
    throw new Error('server 与 session_id 只能二选一；连服务器用 server，操作已有终端用 session_id')
  }
  const bridge = loadSshBridge()
  if (!bridge) throw new Error(sshBridgeFailureReason())

  const connected = await bridge.ensureSshSession(
    serverRef,
    numOf(raw.cols) || undefined,
    numOf(raw.rows) || undefined
  )

  const command = String(raw.command ?? '')
  if (!command.trim()) {
    return JSON.stringify({
      session_id: connected.sessionId,
      origin: 'ssh',
      server: `${connected.profile.username}@${connected.profile.host}`,
      reused: connected.reused,
      note: `已连接 ${connected.profile.name}（${connected.profile.username}@${connected.profile.host}）。用 shell_exec({ session_id: "${connected.sessionId}", command }) 在这个 SSH 会话里执行命令，或用 shell_file 传文件。`
    })
  }

  // 有命令：写进这条 SSH 会话，复用「在已有终端执行 + 结束标记取输出」那套语义。
  return runShellExecInTerminal(raw, { id: connected.sessionId })
}

export async function runShellExec(
  raw: Record<string, unknown>,
  workspace: string
): Promise<string> {
  // server 分支：连接（或复用）一台已保存的 SSH 服务器，注册成 origin='ssh' 的
  // 终端会话。有 command 就在这条会话里执行，没有就只连接并返回 session_id。
  // 这是「新建 SSH 终端」的入口，与 session_id:'new'（新建本机终端）并列；
  // 模型只通过 shell_exec 一个工具操作所有终端，不额外开 ssh_connect。
  const serverRef = typeof raw.server === 'string' ? raw.server.trim() : ''
  if (serverRef) return runShellExecOnServer(raw, serverRef)

  // 显式 session_id / "active" 时，把命令写进用户看得见的那个终端（本地 / SSH），
  // 不新建会话。这是原 terminal_write + terminal_read 的能力合并点。返回 null
  // 表示模型没指定终端，走下面的本机新终端——沿用哪个终端由模型自己决定，
  // 依据是上一次结果里回显的 session_id。
  const target = resolveTerminalTarget(raw)
  if (target) return runShellExecInTerminal(raw, target)

  const command = String(raw.command ?? '').trim()
  if (!command) throw new Error('command 不能为空')
  guardShellCommand(command)

  const paths = createPaths(workspace)
  const cwdAbs = paths.resolveWorkspacePath(raw.cwd ?? '')
  const description = String(raw.description ?? '').trim()
  const timeoutMs = clampTimeout(numOf(raw.timeout))
  const wantBackground = raw.run_in_background === true || raw.run_in_background === 'true'
  const started = Date.now()

  const useBackground = wantBackground && !backgroundDisabled()
  if (useBackground) {
    if (countRunningBackground() >= MAX_BACKGROUND_SHELLS) {
      return JSON.stringify({
        error: `后台 shell 已达上限（${MAX_BACKGROUND_SHELLS} 个），先用 kill_shell 结束一个再试`,
        background_shells: listRunningBackground()
      })
    }
  }

  // 默认走 pty：真终端能跑 isatty 相关命令，进程也带 AI_TAG，方便「进程管理器」面板认领。
  // 原生模块在个别平台加载不到时自动退回管道，别让命令直接跑不了。
  // 启动前先拿到补齐后的 PATH：GUI 启动的应用只有 launchd 那份，
  // 命令里的 node / npm / npx 会变成 "command not found"。
  const shellPath = await systemPath()
  const useTty = loadPty() !== null
  const session = useTty
    ? spawnTty(command, cwdAbs, description, shellPath)
    : spawnPipe(command, cwdAbs, shellPath)

  // 运行即登记 AI 页签：快速前台命令也实时可见（结束后由 markExit 延时撤掉）。
  // 管道兜底模式没有真终端流，不值得为它开页签，只走后台登记。
  if (useTty) ensureMirror(session, command, description, cwdAbs, started)

  if (useBackground) {
    const bg = registerBackground(session, command, description, cwdAbs, 'explicit', started)
    await collect(session, BACKGROUND_INITIAL_WAIT_MS)
    return JSON.stringify(backgroundPayload(bg, paths, 'explicit'))
  }

  const output = await collect(session, timeoutMs)
  if (session.exited) {
    sessions.delete(session.id)
    const body = baseResult(session, output, started, cwdAbs, paths, false)
    releaseSpool(session)
    return JSON.stringify(body)
  }

  // 前台等太久：能转后台就转（不杀进程，状态全保留），否则按超时结束
  if (!autoBackgroundDisabled() && isAutoBackgroundAllowed(command)) {
    const bg = registerBackground(session, command, description, cwdAbs, 'timeout', started)
    await collect(session, BACKGROUND_INITIAL_WAIT_MS)
    return JSON.stringify({
      ...backgroundPayload(bg, paths, 'timeout'),
      foreground_timeout_ms: timeoutMs,
      note: `命令在前台等了 ${Math.round(timeoutMs / 1000)} 秒仍未结束，已转入后台继续运行（进程没有被杀，输出和状态都在）。用 bash_output({ shell_id }) 读输出，用 kill_shell({ shell_id }) 结束；不要轮询。`
    })
  }

  kill(session)
  await collect(session, 300)
  sessions.delete(session.id)
  const timedOut = true
  const timeoutBody = baseResult(session, output, started, cwdAbs, paths, timedOut)
  releaseSpool(session)
  return JSON.stringify({
    ...timeoutBody,
    note: `命令超过 ${Math.round(timeoutMs / 1000)} 秒被终止。需要长时间运行请传 run_in_background: true`
  })
}

/**
 * 在用户已打开的终端（本地页签 / SSH 会话）里执行一条命令。
 *
 * 命令直接写进用户看得见的那个终端，所以执行过程天然实时展示；结束后从
 * 注册表回放缓冲里取「本次新增」的输出返回。POSIX shell 用打印随机标记 +
 * $? 判断结束，不依赖提示符格式；raw 模式不追加标记，按「输出安静」判断。
 */
async function runShellExecInTerminal(
  raw: Record<string, unknown>,
  target: TerminalTarget
): Promise<string> {
  const sessionId = target.id
  const record = terminalRegistry.get(sessionId)
  if (!record) throw new Error('终端会话不存在或已退出')
  if (!record.alive) throw new Error('终端会话已退出')
  if (record.origin === 'ai') {
    throw new Error(
      'AI 页签是一次性命令会话，不能再往里执行命令；后台任务请用 bash_output / write_stdin'
    )
  }
  if (raw.run_in_background === true || raw.run_in_background === 'true') {
    throw new Error(
      'session_id 为 active 或具体 id 时不能 run_in_background；需要后台任务请用 session_id "new" 调用 shell_exec'
    )
  }

  const command = String(raw.command ?? '')
  if (!command) throw new Error('command 不能为空')
  const rawMode = raw.raw === true || raw.raw === 'true'
  if (!rawMode) guardShellCommand(command)

  const timeoutMs = clampTimeout(numOf(raw.timeout))
  const started = Date.now()
  const from = terminalRegistry.bufferLength(sessionId)

  let marker: string | null = null
  if (rawMode) {
    terminalRegistry.write(sessionId, command, 'ai')
  } else {
    marker = `__EVERYCODE_${randomBytes(6).toString('hex')}__`
    terminalRegistry.write(sessionId, buildTerminalCommand(command, marker, record), 'ai')
  }

  const outcome = await waitTerminalOutcome(sessionId, from, marker, timeoutMs, rawMode)
  return JSON.stringify(terminalExecPayload(record, outcome, marker, rawMode, started))
}

/**
 * 把命令包成「执行 + 打印结束标记」一次写入。用 \r 模拟回车；
 * POSIX 用 printf + $?，Windows 本地页签按 PowerShell / cmd 换语法。
 */
function buildTerminalCommand(command: string, marker: string, record: RegistrySession): string {
  // 终端里回车是 \r；多行命令逐行发送，heredoc 会照常等待结束符。
  const body = command.replace(/\r\n/g, '\n').replace(/\n/g, '\r').replace(/\r+$/, '')
  const isWinLocal = process.platform === 'win32' && record.origin === 'user'
  const label = (record.shell || '').toLowerCase()
  if (isWinLocal && (label.includes('powershell') || label.includes('pwsh'))) {
    return `${body}\rWrite-Output ("${marker}:" + $LASTEXITCODE)\r`
  }
  if (isWinLocal && label === 'cmd') {
    return `${body}\recho ${marker}:%errorlevel%\r`
  }
  return `${body}\rprintf '\\n${marker}:%s\\n' "$?"\r`
}

interface TerminalExecOutcome {
  text: string
  code: number | null
  exited: boolean
  timedOut: boolean
}

/** 轮询回放缓冲，直到看到结束标记 / 输出安静（raw）/ 会话退出 / 超时。 */
async function waitTerminalOutcome(
  id: string,
  from: number,
  marker: string | null,
  timeoutMs: number,
  rawMode: boolean
): Promise<TerminalExecOutcome> {
  const deadline = Date.now() + timeoutMs
  const markerRe = marker ? new RegExp(`${escapeRegExp(marker)}:(-?\\d*)`) : null
  let text = ''
  let lastChangeAt = Date.now()

  for (;;) {
    const record = terminalRegistry.get(id)
    if (!record) {
      // 用户 / SSH 会话退出后注册表立即删记录；保留上一轮已经拿到的输出
      return { text, code: null, exited: true, timedOut: false }
    }
    const current = readTerminalSince(id, from)
    if (current !== text) {
      text = current
      lastChangeAt = Date.now()
    }
    if (markerRe) {
      const match = markerRe.exec(text)
      if (match) {
        return {
          text: text.slice(0, match.index),
          code: match[1] ? Number(match[1]) : 0,
          exited: false,
          timedOut: false
        }
      }
    }
    if (!record.alive) {
      return { text, code: record.exitCode, exited: true, timedOut: false }
    }
    if (rawMode && Date.now() - lastChangeAt >= TERMINAL_RAW_IDLE_MS) {
      return { text, code: null, exited: false, timedOut: false }
    }
    if (Date.now() >= deadline) {
      return { text, code: null, exited: false, timedOut: true }
    }
    await sleep(TERMINAL_EXEC_POLL_MS)
  }
}

/** 读「从 from 开始到当前」的新增输出；缓冲被裁剪时退化为读尾部。 */
function readTerminalSince(id: string, from: number): string {
  const total = terminalRegistry.bufferLength(id)
  if (total <= 0) return ''
  const want = total > from ? total - from : total
  return terminalRegistry.readTail(id, Math.min(want, TERMINAL_EXEC_MAX_READ))
}

function terminalExecPayload(
  record: RegistrySession,
  outcome: TerminalExecOutcome,
  marker: string | null,
  rawMode: boolean,
  started: number
): Record<string, unknown> {
  const cleaned = cleanTerminalOutput(outcome.text, marker)
  const spillPath = cleaned.length > MAX_INLINE_CHARS ? spillOutput(cleaned) : null
  const text = limitOutput(cleaned, MAX_INLINE_CHARS, spillPath)
  const body: Record<string, unknown> = {
    session_id: record.id,
    terminal:
      record.origin === 'ssh' ? `${record.title}（ssh ${record.remote ?? ''}）` : record.title,
    origin: record.origin,
    output: text.text || '（暂无输出）',
    wall_time_ms: Date.now() - started
  }
  if (rawMode) {
    body.raw = true
  } else {
    body.exit_code = outcome.timedOut ? -1 : (outcome.code ?? 0)
  }
  if (outcome.exited) body.exited = true
  if (outcome.timedOut) {
    body.timed_out = true
    body.note =
      '命令在 timeout 内没有结束，可能仍在目标终端里运行；返回的是当时的输出快照。' +
      '可再次用 shell_exec({ session_id }) 读取，或传 raw: true 发送 Ctrl+C（"\\u0003"）。'
  }
  if (spillPath) {
    body.output_path = spillPath
    body.output_bytes = Buffer.byteLength(cleaned)
    body.output_truncated = true
  }
  if (text.omitted) body.output_omitted_bytes = text.omitted
  return body
}

/** 剥 ANSI，并去掉命令回显里那行结束标记（含随机 nonce，不会误伤正常输出）。 */
function cleanTerminalOutput(text: string, marker: string | null): string {
  let out = normalizeTtyOutput(text)
  if (marker) {
    out = out
      .split('\n')
      .filter((line) => !line.includes(marker))
      .join('\n')
  }
  return out.trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function runWriteStdin(
  raw: Record<string, unknown>,
  workspace: string
): Promise<string> {
  const id = numOf(raw.session_id)
  if (!id) throw new Error('session_id 不能为空')
  const session = sessions.get(id)
  if (!session) throw new Error('unknown session_id')
  if (session.exited) throw new Error('session already exited')
  const chars = raw.chars == null ? '' : String(raw.chars)
  // pty 会话里写进去的是按键/密码，不能按命令的语法去判危险；
  // 而且 pty 用的是 `shell -c command`，命令结束后 shell 就退了，写不进新命令。
  if (chars && !session.tty) guardShellCommand(chars)
  const started = Date.now()
  const mark = session.chunks.length
  if (chars) session.write(chars)
  const yieldMs = chars
    ? clampYield(numOf(raw.yield_time_ms), 250)
    : Math.max(clampYield(numOf(raw.yield_time_ms), emptyPollFloor), emptyPollFloor)
  const output = await collect(session, yieldMs, mark)
  const paths = createPaths(workspace)
  // 这里拿到的是「这次新增的那段」，不是命令的全部输出，不能拿全文文件覆盖它
  const body = baseResult(session, output, started, session.cwdAbs, paths, false, false)
  if (session.exited) {
    sessions.delete(session.id)
    releaseSpool(session)
    return JSON.stringify(body)
  }
  return JSON.stringify({ ...body, session_id: session.id })
}

/** 读后台任务的输出：不等待，给当前快照 + 状态。 */
export function runBashOutput(raw: Record<string, unknown>, workspace: string): string {
  const shellId = resolveShellId(raw)
  if (!shellId) throw new Error('shell_id 不能为空')
  const bg = backgroundShells.get(shellId)
  if (!bg) {
    return JSON.stringify({
      shell_id: shellId,
      found: false,
      message: `没有找到 id 为 ${shellId} 的后台任务，可能 id 写错，或任务结束超过 ${
        BACKGROUND_RETENTION_MS / 60_000
      } 分钟已被清理`
    })
  }
  refreshBackgroundStatus(bg)
  const paths = createPaths(workspace)
  const rawText = normalize(sessionText(bg.session))
  const filter = typeof raw.filter === 'string' ? raw.filter.trim() : ''
  // 文件跟着会话走：会话里可能还没滚出内存窗口，此时 spool 为 null
  const spool = bg.session.spill
  const memoryBytes = Buffer.byteLength(rawText)
  const body: Record<string, unknown> = {
    shell_id: bg.id,
    status: bg.status,
    running: bg.status === 'running',
    command: bg.command,
    cwd: paths.workspaceRelative(bg.cwdAbs),
    wall_time_ms: Date.now() - bg.startedAt,
    background: true,
    reason: bg.reason,
    tty: bg.session.tty,
    // 内存窗口之外的内容都在这个文件里：中段不会丢，用 read / grep 查
    output_path: spool?.path ?? null,
    output_bytes: spool ? spool.bytes : memoryBytes
  }
  if (spool?.capped) body.output_file_capped = true
  if (bg.session.exited) {
    body.exit_code = bg.session.exitCode ?? 0
    body.exitCode = bg.session.exitCode ?? 0
  }
  let text = rawText
  if (filter) {
    try {
      const re = new RegExp(filter, 'i')
      // 文件能读就扫全文，别让 filter 只作用在尾部窗口上
      const fileText = readSpoolText(spool)
      const target = fileText ?? rawText
      const kept = target
        .split('\n')
        .filter((line) => re.test(line))
        .join('\n')
      body.filter = filter
      body.filter_scope = fileText ? 'file' : 'window'
      body.lines_matched = kept ? kept.split('\n').length : 0
      text = kept
    } catch {
      body.filter_error = `无效的正则：${filter}`
    }
  }
  const clipped = clipTail(text)
  body.output = clipped.text
  body.output_truncated = clipped.omitted > 0 || memoryBytes < (spool?.bytes ?? 0)
  if (clipped.omitted) body.output_omitted_bytes = clipped.omitted
  if (bg.status === 'running') {
    body.note = spool?.path
      ? '任务仍在运行。完整输出持续写入 output_path，用 read / grep 看全文；正常情况不用轮询。'
      : '任务仍在运行。正常情况不用轮询；需要收尾时再调 bash_output 或 kill_shell。'
  } else {
    body.note = spool?.path
      ? `任务已结束（${bg.status}）。output 只是尾部窗口，全文在 output_path，用 read / grep 查看。`
      : `任务已结束（${bg.status}），输出为最终结果。`
  }
  return JSON.stringify(body)
}

/** 结束后台任务：连同 shell 拉起的整棵进程树一起杀。 */
export async function runKillShell(
  raw: Record<string, unknown>,
  workspace: string
): Promise<string> {
  const shellId = resolveShellId(raw)
  if (!shellId) throw new Error('shell_id 不能为空')
  const bg = backgroundShells.get(shellId)
  if (!bg) {
    return JSON.stringify({
      shell_id: shellId,
      found: false,
      message: `没有找到 id 为 ${shellId} 的后台任务，可能已经结束并被清理`
    })
  }
  if (bg.status !== 'running') {
    return JSON.stringify({
      shell_id: bg.id,
      status: bg.status,
      message: '任务已经结束，无需再结束'
    })
  }
  bg.status = 'killed'
  bg.endedAt = Date.now()
  bg.session.kill()
  await collect(bg.session, 300)
  // 落盘文件留给过期清理回收（bg 仍持有会话），这里只把最后几帧收进内存窗口
  if (bg.session.mirrorId) terminalRegistry.remove(bg.session.mirrorId)
  sessions.delete(bg.session.id)
  const paths = createPaths(workspace)
  const normalized = normalize(sessionText(bg.session))
  const clipped = clipTail(normalized)
  const spool = bg.session.spill
  return JSON.stringify({
    shell_id: bg.id,
    status: 'killed',
    exit_code: -1,
    output: clipped.text,
    output_path: spool?.path ?? null,
    output_bytes: spool ? spool.bytes : Buffer.byteLength(normalized),
    output_truncated: clipped.omitted > 0,
    cwd: paths.workspaceRelative(bg.cwdAbs),
    message: 'Command killed successfully.'
  })
}

/**
 * shell_session_list：把「现在能操作哪些会话」摊开给模型，避免它靠上一次结果猜 id。
 *
 * 只列真正可操作的句柄，分两组：
 * - terminals：用户本地 / SSH 页签。`session_id` 交给 shell_exec 在同一终端继续执行。
 * - backgrounds：后台任务。`shell_id` 交给 bash_output / kill_shell，
 *   其中的数字 `session_id` 交给 write_stdin。
 *
 * AI 镜像页签（origin=ai）是一次性命令会话，不能再写命令，后台任务已用 backgrounds
 * 的句柄表示，所以这里统一不列，免得模型拿到 `ai-<n>` 这种用不了的 id。
 */
export function runShellSessionList(_raw: Record<string, unknown>, workspace: string): string {
  const paths = createPaths(workspace)
  const activeId = terminalRegistry.getActiveTerminalId()

  const terminals: Record<string, unknown>[] = []
  for (const info of terminalRegistry.listAll()) {
    const origin = info.origin ?? 'user'
    // AI 镜像页签只读且无法再执行命令；后台任务的镜像已由 backgrounds 表达，跳过。
    if (origin === 'ai') continue
    const entry: Record<string, unknown> = {
      kind: 'terminal',
      session_id: info.id,
      origin,
      title: info.title,
      cwd: info.cwd,
      active: info.id === activeId,
      next: `shell_exec({ session_id: "${info.id}" })`
    }
    if (info.exited) entry.exited = true
    if (origin === 'ssh' && info.remote) entry.remote = info.remote
    terminals.push(entry)
  }

  // 已保存的 SSH 服务器：让模型「看见」有哪些服务器可连，而不是靠猜名字。
  // 与 terminals 里的 ssh 会话是同一份连接：已连接时 session_alive=true 并带 session_id。
  const servers: Record<string, unknown>[] = []
  let serversNote: string | undefined
  const bridge = loadSshBridge()
  if (bridge) {
    try {
      for (const server of bridge.listSshServers()) {
        const entry: Record<string, unknown> = {
          kind: 'server',
          id: server.id,
          name: server.name,
          remote: `${server.username}@${server.host}:${server.port}`,
          connected: server.session_alive,
          has_secret: server.hasSecret
        }
        if (server.session_alive && server.session_id) entry.session_id = server.session_id
        if (server.lastConnectedAt) entry.last_connected_at = server.lastConnectedAt
        entry.next =
          server.session_alive && server.session_id
            ? `shell_exec({ session_id: "${server.session_id}", command })`
            : `shell_exec({ server: "${server.name}" }) 连接`
        servers.push(entry)
      }
    } catch (err) {
      serversNote = err instanceof Error ? err.message : String(err)
    }
  } else {
    serversNote = 'SSH 能力不可用，servers 未列出'
  }

  const backgrounds: Record<string, unknown>[] = []
  for (const bg of backgroundShells.values()) {
    refreshBackgroundStatus(bg)
    backgrounds.push({
      kind: 'background',
      shell_id: bg.id,
      // 数字 session_id 是 write_stdin 的入参；shell_id 是 bash_output / kill_shell 的入参。
      session_id: bg.session.id,
      status: bg.status,
      running: bg.status === 'running',
      reason: bg.reason,
      command: clipCommand(bg.command),
      cwd: paths.workspaceRelative(bg.cwdAbs),
      elapsed_ms: (bg.endedAt ?? Date.now()) - bg.startedAt,
      next: `bash_output({ shell_id: "${bg.id}" }) 读输出，kill_shell({ shell_id: "${bg.id}" }) 结束`
    })
  }

  const body: Record<string, unknown> = {
    active_terminal: activeId,
    terminals,
    backgrounds,
    servers,
    counts: {
      terminals: terminals.length,
      backgrounds: backgrounds.length,
      running_background: backgrounds.filter((item) => item.running).length,
      servers: servers.length
    },
    note:
      'terminals 的 session_id 交给 shell_exec 在同一终端继续执行；' +
      'backgrounds 的 shell_id 交给 bash_output / kill_shell，其中的数字 session_id 交给 write_stdin；' +
      'servers 是已保存的 SSH 服务器，用 shell_exec({ server: name }) 连接（已连接时直接用 session_id），shell_file 传文件也用同一个 server 或 session_id。'
  }
  if (serversNote) body.servers_note = serversNote
  return JSON.stringify(body)
}

function backgroundPayload(
  bg: BackgroundShell,
  paths: WorkspacePaths,
  reason: BackgroundReason
): Record<string, unknown> {
  refreshBackgroundStatus(bg)
  const normalized = normalize(sessionText(bg.session))
  const text = clipTail(normalized)
  const spool = bg.session.spill
  return {
    task_id: bg.id,
    shell_id: bg.id,
    session_id: bg.session.id,
    status: bg.status,
    running: bg.status === 'running',
    background: true,
    reason,
    command: bg.command,
    cwd: paths.workspaceRelative(bg.cwdAbs),
    exit_code: bg.session.exited ? (bg.session.exitCode ?? 0) : null,
    wall_time_ms: Date.now() - bg.startedAt,
    output: text.text,
    output_path: spool?.path ?? null,
    output_bytes: spool ? spool.bytes : Buffer.byteLength(normalized),
    output_truncated: text.omitted > 0 || Buffer.byteLength(normalized) < (spool?.bytes ?? 0),
    tty: bg.session.tty,
    note:
      (reason === 'explicit'
        ? '命令已在后台启动，本次调用立即返回。用 bash_output({ shell_id }) 读输出，用 kill_shell({ shell_id }) 结束；不要写循环轮询，它在后台会继续跑。'
        : '命令已转入后台继续运行。用 bash_output({ shell_id }) 读输出，用 kill_shell({ shell_id }) 结束；不要轮询。') +
      (spool?.path
        ? '完整输出会一直写进 output_path 指向的文件，中途随时可用 read / grep 查看。'
        : '')
  }
}

function resolveShellId(raw: Record<string, unknown>): string {
  const direct = String(raw.shell_id ?? raw.task_id ?? '').trim()
  if (direct) return direct
  const sessionId = numOf(raw.session_id)
  const mapped = sessionId ? backgroundBySession.get(sessionId) : undefined
  return mapped ?? ''
}

function countRunningBackground(): number {
  let count = 0
  for (const bg of backgroundShells.values()) {
    refreshBackgroundStatus(bg)
    if (bg.status === 'running') count += 1
  }
  return count
}

function listRunningBackground(): string[] {
  return Array.from(backgroundShells.values())
    .filter((bg) => bg.status === 'running')
    .map((bg) => `${bg.id}: ${bg.command.slice(0, 60)}`)
}

function registerBackground(
  session: ShellSession,
  command: string,
  description: string,
  cwdAbs: string,
  reason: BackgroundReason,
  startedAt: number
): BackgroundShell {
  const existing = backgroundBySession.get(session.id)
  if (existing) {
    const bg = backgroundShells.get(existing)
    if (bg) return bg
  }
  const bg: BackgroundShell = {
    id: `bash_${++backgroundSeq}`,
    session,
    command,
    description,
    cwdAbs,
    reason,
    status: 'running',
    startedAt,
    endedAt: null
  }
  // 转后台之前已经收到的输出先落盘，之后的 chunk 由 pushChunk 持续追加
  ensureSessionSpool(session)
  if (session.exited) {
    bg.status = session.exitCode === 0 ? 'completed' : 'failed'
    bg.endedAt = Date.now()
  }
  backgroundShells.set(bg.id, bg)
  backgroundBySession.set(session.id, bg.id)
  const group = aiGroups.get(session.pid)
  if (group) group.taskId = bg.id
  startBackgroundCleanup()
  // 后台会话沿用统一会话注册表里的 AI 页签（spawn 时已登记，这里兜底补齐）
  if (!session.mirrorId) {
    ensureMirror(session, command, description, cwdAbs, bg.startedAt, sessionText(session))
  }
  return bg
}

/**
 * 把 AI 会话登记进统一终端注册表：运行期间在对应目录的终端里
 * 以只读「AI」页签实时显示输出流——用户全程看得见 agent 在跑什么。
 * 幂等（mirrorId 已存在直接跳过）；转后台的会话沿用这条流继续喂输出。
 */
function ensureMirror(
  session: ShellSession,
  command: string,
  description: string,
  cwdAbs: string,
  startedAt: number,
  seed?: string
): void {
  if (session.mirrorId) return
  const mirrorId = `ai-${session.id}`
  session.mirrorId = mirrorId
  terminalRegistry.create({
    id: mirrorId,
    origin: 'ai',
    cwd: cwdAbs,
    title: description || command.split('\n')[0].slice(0, 40),
    description,
    cols: ttyCols,
    rows: ttyRows,
    createdAt: startedAt,
    userWritable: false,
    // 登记时已经产出的输出直接进回放缓冲；之后的输出由 pushChunk 喂 ingest
    seed,
    proc: {
      pid: session.pid,
      write: (data) => session.write(data),
      resize: (cols, rows) => session.resize(cols, rows),
      // 进程管理器同一条路径：连同 shell 拉起的进程树一起结束
      kill: () => {
        void killManagedProcess({ sessionId: session.id })
      }
    }
  })
}

function refreshBackgroundStatus(bg: BackgroundShell): void {
  if (bg.status !== 'running') return
  if (!bg.session.exited) return
  bg.status = bg.session.exitCode === 0 ? 'completed' : 'failed'
  bg.endedAt = Date.now()
}

/** 过期清理：结束后超过保留期就删任务和历史输出，别让长会话越攒越多。 */
function startBackgroundCleanup(): void {
  if (cleanupTimer) return
  cleanupTimer = setInterval(() => {
    const now = Date.now()
    for (const [id, bg] of backgroundShells) {
      if (bg.status === 'running') continue
      if (!bg.endedAt) continue
      if (now - bg.endedAt < BACKGROUND_RETENTION_MS) continue
      const file = releaseSpool(bg.session)
      if (file) {
        try {
          fs.rmSync(file, { force: true })
        } catch {
          // 文件被占用（Windows 上偶发）就留给临时目录的 TTL 清理
        }
      }
      terminalRegistry.remove(bg.session.mirrorId)
      backgroundShells.delete(id)
      backgroundBySession.delete(bg.session.id)
      sessions.delete(bg.session.id)
    }
  }, BACKGROUND_CLEANUP_MS)
  cleanupTimer.unref?.()
}

/**
 * 管道模式：pty 不可用时的兜底，输出是纯文本。
 *
 * 这条路径原本直接继承 process.env，等于把 GUI 那份残缺 PATH 带下去，
 * 又因为是 `sh -c` 不读任何 profile，命令里的 node / npm 必然找不到。
 * 所以和 tty 路径一样用 buildShellEnv 清掉 Electron 变量，再显式塞入补齐后的 PATH。
 */
function spawnPipe(command: string, cwd: string, shellPath: string): ShellSession {
  const tag = newAiTag()
  const env = buildShellEnv({ term: 'dumb', color: false, noPager: true })
  env.PATH = shellPath
  env[AI_TAG_ENV] = tag
  const child: ChildProcess = spawnShell(command, cwd, env)
  const session = newSession(
    cwd,
    false,
    {
      write: (data) => child.stdin?.write(data),
      kill: () => {
        try {
          child.kill('SIGKILL')
        } catch {
          // 进程可能已经自己退了
        }
      }
    },
    { pid: child.pid ?? 0, command, description: '', tag }
  )
  const push = (buf: Buffer): void => {
    pushChunk(session, buf.toString('utf8'))
  }
  child.stdout?.on('data', push)
  child.stderr?.on('data', push)
  child.on('close', (code) => markExit(session, code ?? 0))
  child.on('error', (err) => {
    pushChunk(session, err.message)
    markExit(session, 1)
  })
  return session
}

/**
 * tty 模式：`shell -l -c command`。
 *
 * 命令通过 argv 传给 shell，所以不会有命令回显、也没有提示符混进结果；
 * shell 跟着命令一起退出，onExit 给的退出码就是这条命令的真实退出码，
 * 不需要用 sentinel（打印 $?）那套解析。
 *
 * `-l` 只会读 .zprofile / .bash_profile，把这些装在 .zshrc / .bashrc 里的
 * nvm、fnm 用户拿不到；所以父进程还得把补齐后的 PATH 放进环境里，
 * 让登录 shell 在这份基础上再往下加，而不是从 launchd 的空壳开始。
 */
function spawnTty(
  command: string,
  cwd: string,
  description: string,
  shellPath: string
): ShellSession {
  const pty = loadPty()
  if (!pty) throw new Error(ptyFailureReason())
  const shell = resolveShell()
  const tag = newAiTag()
  // 彩色要开着：这条 pty 同时镜像成终端页签给用户看，关掉颜色页签就是一片灰。
  // 模型读到的输出在 normalizeTtyOutput 里统一剥 ANSI，不会把转义序列塞进上下文。
  const env = buildShellEnv({ noPager: true })
  env.PATH = shellPath
  env[AI_TAG_ENV] = tag
  const term: IPty = pty.spawn(shell.file, commandArgs(shell, command), {
    name: 'xterm-256color',
    cols: ttyCols,
    rows: ttyRows,
    cwd,
    env
  })
  const session = newSession(
    cwd,
    true,
    {
      write: (data) => {
        try {
          term.write(data)
        } catch {
          // 进程在写入瞬间退出，忽略
        }
      },
      kill: () => {
        // 只杀 shell 会留下它的子孙（npm run dev → node），进程组一起带走
        killPtyTree(term)
      },
      resize: (cols, rows) => {
        try {
          term.resize(cols, rows)
        } catch {
          // 进程在调整瞬间退出，忽略
        }
      }
    },
    { pid: term.pid, command, description, tag }
  )
  term.onData((chunk) => pushChunk(session, chunk))
  term.onExit(({ exitCode }) => {
    // 让最后一帧输出先落进 chunks，再标记退出（pty 的 data / exit 事件顺序不保证）
    setTimeout(() => markExit(session, typeof exitCode === 'number' ? exitCode : 0), 10)
  })
  watchPtyExit(session, term.pid)
  return session
}

/**
 * pty 的 exit 事件偶尔会丢（助手进程先退、socket 没关，或者退出发生在监听挂上之前），
 * 丢了以后 collect 只能干等到前台超时，短命令也要卡两分钟。
 * 这里用 pid 探活兜底：进程确实没了就补一次退出，onExit 正常时不重复。
 */
function watchPtyExit(session: ShellSession, pid: number): void {
  if (!Number.isFinite(pid) || pid <= 0) return
  const deadline = Date.now() + 10_000
  const timer = setInterval(() => {
    if (session.exited || Date.now() > deadline) {
      clearInterval(timer)
      return
    }
    try {
      process.kill(pid, 0)
    } catch (err) {
      // ESRCH = 进程不存在；EPERM 只是没权限，进程还活着。
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return
      clearInterval(timer)
      // 留一拍让 exit 事件先到，避免重复标记。
      setTimeout(() => {
        if (!session.exited) markExit(session, 0)
      }, 50)
    }
  }, 250)
  timer.unref?.()
}

function pushChunk(session: ShellSession, chunk: string): void {
  const spilled = session.spill !== null
  session.chunks.push(chunk)
  if (spilled) {
    // 文件已经建好，逐帧追加
    appendSessionSpool(session, chunk)
  } else if (session.chunks.length > 5_000) {
    // 马上要裁掉前段：先把至今为止的全文落盘（这次 join 里已经含本帧）
    ensureSessionSpool(session)
  }
  // 长跑进程会一直产输出：chunks 攒太多会拖垮内存，滚动压成一段。
  // 压之前上面的分支已经保证全文在文件里，不会因为压缩丢掉开头。
  if (session.chunks.length > 5_000) {
    session.chunks = [session.chunks.join('').slice(-BACKGROUND_TAIL_CHARS)]
  }
  session.recent += chunk
  if (session.recent.length > BACKGROUND_TAIL_CHARS * 2) {
    session.recent = session.recent.slice(-BACKGROUND_TAIL_CHARS)
  }
  // 转后台的会话同时在统一会话注册表里：页签渲染、回放、AI 工具共用这一条流
  if (session.mirrorId) terminalRegistry.ingest(session.mirrorId, chunk)
  wake(session)
}

function markExit(session: ShellSession, code: number): void {
  session.exitCode = code
  session.exited = true
  const bgId = backgroundBySession.get(session.id)
  const bg = bgId ? backgroundShells.get(bgId) : undefined
  if (bg && bg.status === 'running') {
    bg.status = code === 0 ? 'completed' : 'failed'
    bg.endedAt = Date.now()
  }
  if (session.mirrorId) {
    terminalRegistry.markExit(session.mirrorId, code)
    // 没转后台的快速前台命令：页签停留片刻给用户看清刚跑了什么，然后自动撤掉
    if (!backgroundBySession.has(session.id)) {
      const mirrorId = session.mirrorId
      const timer = setTimeout(() => {
        if (!backgroundBySession.has(session.id)) terminalRegistry.remove(mirrorId)
      }, AI_MIRROR_RETENTION_MS)
      timer.unref?.()
    }
  }
  wake(session)
}

function newSession(
  cwdAbs: string,
  tty: boolean,
  io: { write(data: string): void; kill(): void; resize?(cols: number, rows: number): void },
  meta: { pid: number; command: string; description: string; tag: string }
): ShellSession {
  const session: ShellSession = {
    id: allocateId(),
    cwdAbs,
    chunks: [],
    recent: '',
    spill: null,
    exited: false,
    exitCode: null,
    tty,
    pid: meta.pid,
    command: meta.command,
    description: meta.description,
    tag: meta.tag,
    startedAt: Date.now(),
    waiters: [],
    write: io.write,
    kill: io.kill,
    resize: io.resize ?? (() => {})
  }
  sessions.set(session.id, session)
  if (meta.pid > 0 && process.platform !== 'win32') {
    aiGroups.set(meta.pid, {
      pgid: meta.pid,
      tag: meta.tag,
      command: meta.command,
      description: meta.description,
      cwd: cwdAbs,
      startedAt: session.startedAt,
      taskId: null
    })
    if (aiGroups.size > 300) {
      // 只是防无限增长：先丢最早登记的，活着的组还会在列表里按会话出现
      const oldest = aiGroups.keys().next().value
      if (oldest !== undefined) aiGroups.delete(oldest)
    }
  }
  if (sessions.size > maxSessions) evict()
  return session
}

function commandArgs(shell: ShellSpec, command: string): string[] {
  if (process.platform === 'win32') {
    const isPwsh = /pwsh|powershell/i.test(shell.label) || /pwsh/i.test(shell.file)
    return isPwsh ? ['-NoLogo', '-Command', command] : ['/d', '/s', '/c', command]
  }
  return [...shell.args.filter((arg) => arg !== '-l'), '-l', '-c', command]
}

function spawnShell(command: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  if (process.platform === 'win32') {
    return spawn('cmd.exe', ['/d', '/s', '/c', command], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
  }
  return spawn('sh', ['-c', command], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
}

function newAiTag(): string {
  return `t${randomBytes(5).toString('hex')}`
}

function allocateId(): number {
  for (let i = 0; i < 20; i++) {
    const id = 1000 + (randomBytes(2).readUInt16BE(0) % 99000)
    if (!sessions.has(id)) return id
  }
  return 1000 + sessions.size
}

function collect(session: ShellSession, ms: number, from = 0): Promise<string> {
  const started = Date.now()
  return new Promise((resolve) => {
    const finish = (): void => {
      session.waiters = session.waiters.filter((item) => item !== finish)
      resolve(session.chunks.slice(from).join(''))
    }
    if (session.exited) {
      finish()
      return
    }
    session.waiters.push(finish)
    setTimeout(finish, Math.max(0, ms - (Date.now() - started)))
  })
}

function wake(session: ShellSession): void {
  if (!session.exited) return
  const waiters = session.waiters.splice(0)
  waiters.forEach((fn) => fn())
}

function sessionText(session: ShellSession): string {
  return session.recent || session.chunks.join('')
}

function baseResult(
  session: ShellSession,
  output: string,
  started: number,
  cwdAbs: string,
  paths: WorkspacePaths,
  timedOut: boolean,
  /** 这次拿到的 output 是否覆盖命令的全部输出（false 时是 write_stdin 那类片段查询） */
  wholeOutput = true
): Record<string, unknown> {
  const raw = normalize(output)
  // chunks 滚出内存窗口后内存里只剩尾部，真正的全文在会话的落盘文件里。
  // 直接读它，超限预览的「开头」才不会凭空少一截。
  const spilled = wholeOutput ? readSpoolText(session.spill) : null
  const source = spilled ?? raw
  // 文件大到不能整个读进内存时，只能给尾部预览，但路径仍然要指过去
  const windowOnly = wholeOutput && !!session.spill && !spilled
  const spillPath =
    source.length > MAX_INLINE_CHARS
      ? (session.spill?.path ?? spillOutput(source))
      : windowOnly
        ? session.spill!.path
        : null
  const text = limitOutput(source, MAX_INLINE_CHARS, spillPath)
  const body: Record<string, unknown> = {
    output: text.text,
    wall_time_ms: Date.now() - started,
    chunk_id: randomBytes(3).toString('hex'),
    cwd: paths.workspaceRelative(cwdAbs),
    tty: session.tty
  }
  if (spillPath) {
    body.output_path = spillPath
    body.output_bytes = Buffer.byteLength(source)
    body.output_lines = countLines(source)
    body.output_truncated = true
  }
  if (text.omitted) body.output_omitted_bytes = text.omitted
  if (session.exited || timedOut) {
    const code = timedOut ? -1 : (session.exitCode ?? 0)
    body.exit_code = code
    body.exitCode = code
    body.stdout = text.text
    if (timedOut) body.timed_out = true
  }
  return body
}

function normalize(text: string, tty = true): string {
  return tty ? normalizeTtyOutput(text) : text
}

/**
 * pty 输出里混着光标控制、颜色、进度条回退符，直接塞给模型纯属浪费 token。
 * 这里剥掉 ANSI、丢掉 \r（进度条反复刷新时它会把一行拆得很难读）。
 */
/* eslint-disable no-control-regex -- 这里要匹配的就是 ANSI 控制序列本身 */
export function normalizeTtyOutput(text: string): string {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r/g, '')
}
/* eslint-enable no-control-regex */

/**
 * 截断保留首尾：编译、构建这类长任务，开头是环境信息、结尾才是「编译成功 / 报错」，
 * 只留头会把最该看的那几行丢掉。中段省略，但全文已经落盘，标记里带上文件路径。
 */
function limitOutput(
  text: string,
  maxChars: number,
  spillPath?: string | null
): { text: string; omitted: number } {
  if (text.length <= maxChars) return { text, omitted: 0 }
  const headChars = Math.floor(maxChars * 0.35)
  const tailChars = maxChars - headChars
  const head = text.slice(0, headChars)
  const tail = text.slice(text.length - tailChars)
  const omitted = Buffer.byteLength(text) - Buffer.byteLength(head) - Buffer.byteLength(tail)
  const hint = spillPath
    ? `完整输出已写入临时文件 ${spillPath}，可用 read / grep 查看`
    : '完整输出落盘失败，需要更多内容请在命令里用 tail / grep 裁剪后重跑'
  return {
    text: `${head}\n…(中间 ${omitted} 字节已省略，${hint})…\n${tail}`,
    omitted
  }
}

function countLines(text: string): number {
  if (!text) return 0
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text
  return trimmed.split('\n').length
}

/**
 * 把完整输出写到系统临时目录（os.tmpdir()，Windows 上就是 %TEMP%），返回绝对路径。
 * 文件名只用 [a-z0-9-]，不含冒号等 Windows 非法字符；写失败就返回 null，退回纯预览。
 */
function spillOutput(text: string): string | null {
  try {
    const dir = path.join(os.tmpdir(), SPILL_DIR_NAME)
    fs.mkdirSync(dir, { recursive: true })
    const name = `shell-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.log`
    const file = path.join(dir, name)
    fs.writeFileSync(file, text, 'utf8')
    pruneSpillFiles(dir)
    return file
  } catch {
    return null
  }
}

/** 顺手清理落盘目录：超过保留期的删掉，份数超上限只留最新的；清理失败不影响本次返回。 */
function pruneSpillFiles(dir: string): void {
  try {
    const files = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.log'))
      .map((entry) => {
        const file = path.join(dir, entry.name)
        return { file, mtime: fs.statSync(file).mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    const now = Date.now()
    files.forEach((item, index) => {
      if (index >= SPILL_MAX_FILES || now - item.mtime > SPILL_RETENTION_MS) {
        fs.unlinkSync(item.file)
      }
    })
  } catch {
    // 清理是附带动作，失败就算了
  }
}

/**
 * 会话输出滚出内存窗口时，把已经收到的全文写进文件，之后的帧持续追加。
 * 用同步写：bash_output 的 filter 和超限预览都要在同一次调用里立刻读到同一份内容，
 * 异步流还没来得及 flush 就会读不到（实测 seq 1 20000 会少掉开头几千行）。
 */
function ensureSessionSpool(session: ShellSession): BackgroundSpool | null {
  if (session.spill) return session.spill
  try {
    const dir = path.join(os.tmpdir(), SPILL_DIR_NAME)
    fs.mkdirSync(dir, { recursive: true })
    const name = `shell-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.log`
    const file = path.join(dir, name)
    // 此刻 chunks 还没被裁剪，join 出来就是至今为止的完整输出。
    // 和后续追加保持一致，这里也先剥 ANSI / \r 再写。
    const prefix = normalize(session.chunks.join(''), session.tty)
    fs.writeFileSync(file, prefix, 'utf8')
    session.spill = { path: file, bytes: Buffer.byteLength(prefix), capped: false }
    pruneSpillFiles(dir)
    return session.spill
  } catch {
    // 建不出文件就退回纯内存窗口，命令本身照常跑
    return null
  }
}

/** 把一帧输出追加进会话的落盘文件；没有文件或已到上限时跳过。 */
function appendSessionSpool(session: ShellSession, chunk: string): void {
  const spool = session.spill
  if (!spool || spool.capped) return
  // 和返回给模型的内容保持一致：剥掉 ANSI、丢掉 \r，文件里就是干净文本
  const text = normalize(chunk, session.tty)
  if (!text) return
  const size = Buffer.byteLength(text)
  if (spool.bytes + size > BACKGROUND_SPOOL_MAX_BYTES) {
    spool.capped = true
    return
  }
  try {
    fs.appendFileSync(spool.path, text, 'utf8')
    spool.bytes += size
  } catch {
    // 磁盘满 / 权限：停掉落盘，内存窗口仍然可用
    spool.capped = true
  }
}

/**
 * 解除会话与落盘文件的关联，把路径交给调用方决定删不删。
 * 后台任务由过期清理回收文件；前台任务没人清理，交给临时目录的 TTL。
 */
function releaseSpool(session: ShellSession): string | null {
  const file = session.spill?.path ?? null
  session.spill = null
  return file
}

/** filter 想查全文：文件不大就直接读进内存过滤，太大退回窗口，别把主进程卡住。 */
function readSpoolText(spool: BackgroundSpool | null): string | null {
  if (!spool || spool.bytes > FILTER_FILE_MAX_BYTES) return null
  try {
    return fs.readFileSync(spool.path, 'utf8')
  } catch {
    return null
  }
}

/** 后台输出只留尾部，和 WorkBuddy 的 100KB 尾巴一致。 */
function clipTail(text: string): { text: string; omitted: number } {
  if (text.length <= BACKGROUND_TAIL_CHARS) return { text, omitted: 0 }
  const omitted = text.length - BACKGROUND_TAIL_CHARS
  return {
    text: `[较早的 ${omitted} 字符已省略]\n${text.slice(-BACKGROUND_TAIL_CHARS)}`,
    omitted
  }
}

function clampTimeout(value: number): number {
  if (!value || value <= 0) return DEFAULT_TIMEOUT_MS
  return Math.min(value, MAX_TIMEOUT_MS)
}

function clampYield(value: number, fallback: number): number {
  let ms = value > 0 ? value : fallback
  if (ms < minYield) ms = minYield
  if (ms > maxYield) ms = maxYield
  return ms
}

function kill(session: ShellSession): void {
  session.kill()
}

function evict(): void {
  for (const [id, session] of sessions) {
    if (session.exited) sessions.delete(id)
    if (sessions.size <= maxSessions) return
  }
}

function numOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

interface PsRow {
  pid: number
  ppid: number
  pgid: number
  /** ps 的 etime（跑了多久），用来在没有登记信息时反推启动时间 */
  etime: string
  /** 占一个核的百分比 */
  cpu: number
  /** 常驻内存，KB */
  rss: number
  command: string
  /** 从 ps eww 的环境里读出来的 AI 环境标记（没有就是空串） */
  tag: string
}

/**
 * ps 快照只在面板打开时跑：一次干净的命令行表 + 一次带环境的表（只为读 tag）。
 * 两次各约 10ms，比逐进程查子节点便宜得多。
 * ps 不可用（极简容器）时返回空表，面板退化成只列会话。
 */
function psSnapshot(): PsRow[] | null {
  if (process.platform === 'win32') return winSnapshot()
  let text: string
  try {
    // 干净的命令行：不带 env，标题和成员预览才不会被环境变量刷屏。
    text = execFileSync('ps', ['-Ao', 'pid=,ppid=,pgid=,etime=,pcpu=,rss=,command='], {
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 32 * 1024 * 1024
    })
  } catch {
    return null
  }
  const tags = psEnvTags()
  const rows: PsRow[] = []
  for (const line of text.split('\n')) {
    const matched = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
    if (!matched) continue
    const pid = Number(matched[1])
    rows.push({
      pid,
      ppid: Number(matched[2]),
      pgid: Number(matched[3]),
      etime: matched[4],
      cpu: Number(matched[5]) || 0,
      rss: Number(matched[6]) || 0,
      command: matched[7],
      tag: tags.get(pid) ?? ''
    })
  }
  return rows
}

/**
 * 再跑一次 `ps eww`，只为了从环境里读出 AI_TAG，用来认领逃出进程组的后代。
 * 输出带着整份环境（几百 KB 起步），所以 maxBuffer 放宽到 32MB；失败就当没有 tag。
 */
function psEnvTags(): Map<number, string> {
  const tags = new Map<number, string>()
  let text: string
  try {
    text = execFileSync('ps', ['eww', '-Ao', 'pid=,command='], {
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 32 * 1024 * 1024
    })
  } catch {
    return tags
  }
  for (const line of text.split('\n')) {
    const matched = line.trim().match(/^(\d+)\s+(.*)$/)
    if (!matched) continue
    const tag = matched[2].match(AI_TAG_PATTERN)?.[1]
    if (tag) tags.set(Number(matched[1]), tag)
  }
  return tags
}

/** Windows 上的一次性快照由 PowerShell 给：CIM 提供命令行/内存/创建时间，perf 计数提供 CPU%。 */
interface WinProcRow {
  pid: number
  ppid: number
  rss: number
  ageMs: number
  name: string
  command: string
  cpu: number
}

/**
 * 跑一段 PowerShell 并把结果取回来。
 *
 * Windows 没有 ps，进程管理器只能靠它。两次尝试：系统自带的 Windows PowerShell
 * 优先（一定存在），其次 PowerShell 7。输出编码强制 UTF-8，否则中文命令行会按
 * 936 编码吐出来，整段 JSON 变乱码。
 */
function runPowerShell(script: string): string | null {
  for (const exe of ['powershell.exe', 'pwsh.exe']) {
    try {
      return execFileSync(
        exe,
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          script
        ],
        { encoding: 'utf8', timeout: 15_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }
      )
    } catch {
      // 换下一个解释器；两个都失败就当快照不可用
    }
  }
  return null
}

/**
 * 快照脚本：
 * - Win32_PerfFormattedData_PerfProc_Process 给瞬时 CPU%（多核要除核数，ps 的口径是按单核算）
 * - Win32_Process 给 pid / ppid / 内存 / 创建时间 / 完整命令行
 * 一次进程枚举就够，不要按 pid 逐条查，几百个进程会慢到几秒。
 */
const WIN_SNAPSHOT_SCRIPT = [
  // 用来在结果里认出「本次快照自己的 PowerShell 进程」，避免面板里多出一行幽灵
  '#everycode-proc-snapshot',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "$ErrorActionPreference = 'Stop'",
  '$cpu = @{}',
  'try {',
  '  Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction Stop | ForEach-Object {',
  '    $id = [int]$_.IDProcess',
  '    if ($id -gt 0) { $cpu[$id] = [double]$_.PercentProcessorTime }',
  '  }',
  '} catch { }',
  '$now = Get-Date',
  'Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object {',
  '  $id = [int]$_.ProcessId',
  '  $age = 0',
  '  if ($_.CreationDate) { $age = [int64]($now - $_.CreationDate).TotalMilliseconds }',
  '  $pct = 0.0',
  // 口径对齐 ps 的 pcpu：占满一个核就是 100，多核机器上不除核数
  '  if ($cpu.ContainsKey($id)) { $pct = [math]::Round([math]::Min(100, [double]$cpu[$id]), 1) }',
  '  [pscustomobject]@{',
  '    pid = $id',
  '    ppid = [int]$_.ParentProcessId',
  '    rss = [int64]($_.WorkingSetSize / 1KB)',
  '    ageMs = $age',
  '    name = [string]$_.Name',
  '    command = [string]$_.CommandLine',
  '    cpu = $pct',
  '  }',
  '} | ConvertTo-Json -Compress -Depth 3'
].join('\n')

/** 毫秒 → ps 的 etime 口径（`36:12:05`，小时不封顶），下游 parseEtimeMs 直接吃。 */
function msToEtime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${hours}:${pad(minutes)}:${pad(seconds)}`
}

/**
 * Windows 没有进程组，pid == pgid 那套不成立。
 *
 * 这里按「谁是主应用的直接子进程」倒推组号：pty 拉起的 shell 就是主应用的直接
 * 子进程（实测 conhost 不占这一层），它下面的一切都归到它这一组。这样面板的
 * 「N 个子进程」「整组结束」和终端页签登记的 pgid 能对上。
 */
function assignWindowsGroups(rows: PsRow[]): void {
  const byPid = new Map<number, PsRow>()
  for (const row of rows) byPid.set(row.pid, row)
  for (const row of rows) {
    if (row.pid === process.pid) {
      row.pgid = row.pid
      continue
    }
    let root = row
    for (let guard = 0; guard < 64; guard += 1) {
      const parent = byPid.get(root.ppid)
      if (!parent || parent.pid === process.pid) break
      root = parent
    }
    row.pgid = root.pid
  }
}

/** Windows 版快照；拿不到（PowerShell 被策略挡住 / 超时）时返回 null，面板退回只列会话。 */
function winSnapshot(): PsRow[] | null {
  const text = runPowerShell(WIN_SNAPSHOT_SCRIPT)
  if (text === null) return null
  const trimmed = text.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  // 只有一个进程时 ConvertTo-Json 给的是对象而不是数组
  const list = (Array.isArray(parsed) ? parsed : [parsed]) as WinProcRow[]
  const rows: PsRow[] = []
  for (const item of list) {
    const pid = Number(item?.pid)
    if (!Number.isFinite(pid) || pid <= 0) continue
    const command = String(item.command ?? '').trim() || String(item.name ?? '').trim()
    rows.push({
      pid,
      ppid: Number(item.ppid) || 0,
      pgid: 0,
      etime: msToEtime(Number(item.ageMs) || 0),
      cpu: Math.min(100, Math.max(0, Number(item.cpu) || 0)),
      rss: Number(item.rss) || 0,
      command,
      // Windows 读不到别的进程的环境变量，tag 认领这条路在这是空的
      tag: ''
    })
  }
  if (rows.length === 0) return null
  assignWindowsGroups(rows)
  /*
   * 两次剔除：
   * - 本次快照自己的 PowerShell（命令行里带着上面那个注释）和它拉起的 conhost；
   *   不排除的话，每次刷新都会多一行马上就会消失的幽灵进程。
   * - conhost.exe：Windows 控制台的附属进程，装了 pty 之后每个会话都有一个，
   *   对用户没有意义，macOS 的 ps 里也没有对应物。
   */
  const snapshotPids = new Set(
    rows.filter((row) => row.command.includes('everycode-proc-snapshot')).map((row) => row.pid)
  )
  return rows.filter((row) => {
    if (snapshotPids.has(row.pid) || snapshotPids.has(row.ppid)) return false
    // 命令行可能是 `conhost.exe ...`、`"C:\...\conhost.exe" ...`，也可能是 NT 路径
    // `\??\C:\WINDOWS\system32\conhost.exe ...`，所以只认「路径边界 + conhost.exe」
    if (/(?:^|["\\/])conhost\.exe(\s|$)/i.test(row.command.trim())) return false
    return true
  })
}

function previewMembers(rows: PsRow[]): Array<{ pid: number; command: string }> {
  return rows.slice(0, 4).map((row) => ({
    pid: row.pid,
    command: row.command.length > 120 ? `${row.command.slice(0, 120)}…` : row.command
  }))
}

/** ps 的 etime（"03:12" / "1-02:03:04"）换算成毫秒；解析不出来就是 0。 */
function parseEtimeMs(raw: string): number {
  const matched = raw.match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/)
  if (!matched) return 0
  const days = Number(matched[1] ?? 0)
  const hours = Number(matched[2] ?? 0)
  const minutes = Number(matched[3])
  const seconds = Number(matched[4])
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
}

function clipCommand(command: string): string {
  return command.length > 160 ? `${command.slice(0, 160)}…` : command
}

/** Electron 自己的辅助进程（GPU / 渲染 / 工具 / crashpad）：主应用直接拉起的，不算用户视角的进程。 */
const ELECTRON_HELPER_PATTERN =
  /(Electron Helper|Chrome Helper|crashpad_handler|--type=(gpu|renderer|utility|zygote|crashpad))/i

/**
 * 主应用拉起的进程组：从本进程 pid 顺着 ppid 把 ps 表走一遍。
 *
 * 终端页签的 shell 和 shell_exec 的 shell 都是 pty 子进程，forkpty 时会 setsid，
 * 所以它们的「组号 == pid」，天然是一条独立的进程组；Electron 的 helper 进程
 * 与主进程同组，按组号整体排除即可，不必逐个猜命令行。
 *
 * 这一路是兜底枚举：不依赖任何登记表，脚本里自己 setsid 出来的组也能一次扫到。
 * 子孙被 launchd 收养（daemon 化、双 fork）之后会脱离这棵树，那种只能靠 tag 认领。
 */
function appDescendantGroups(ps: PsRow[]): Map<number, PsRow[]> {
  const childrenByParent = new Map<number, PsRow[]>()
  for (const row of ps) {
    if (ELECTRON_HELPER_PATTERN.test(row.command)) continue
    const list = childrenByParent.get(row.ppid)
    if (list) list.push(row)
    else childrenByParent.set(row.ppid, [row])
  }
  const selfGroup = ps.find((row) => row.pid === process.pid)?.pgid ?? 0
  const groups = new Map<number, PsRow[]>()
  const seen = new Set<number>([process.pid])
  const queue: number[] = [process.pid]
  while (queue.length > 0) {
    const parent = queue.shift() as number
    for (const child of childrenByParent.get(parent) ?? []) {
      if (seen.has(child.pid)) continue
      seen.add(child.pid)
      queue.push(child.pid)
      // 和主进程同组的一律跳过：那是 Electron 自己的 helper / 启动器
      if (child.pgid <= 1 || child.pgid === selfGroup) continue
      const list = groups.get(child.pgid)
      if (list) list.push(child)
      else groups.set(child.pgid, [child])
    }
  }
  return groups
}

/**
 * 「进程管理器」面板的数据源：**以 ps 快照为唯一真相源**。
 *
 * 登记表（sessions / aiGroups / 终端页签）只提供标题、目录这些元数据，不再决定
 * 「谁出现在列表里」：进程在 ps 里查得到就有一行，查不到就不列。这样既不会漏掉
 * 跑出进程组的孤儿（带 EVERYCODE_AI_TAG 的进程会被按 tag 收拢），也不会出现
 * 「已经死掉的幽灵行」。用户终端里手动起的 dev server 也算在内：
 * main/terminal 通过 processSources 登记自己的页签 pgid。
 */
export function listManagedProcesses(): ProcessInfo[] {
  const now = Date.now()
  const ps = psSnapshot()

  // ps 都拿不到（极简容器/权限受限）：只能退化成列活会话 + 终端页签，聊胜于无
  if (!ps) {
    const degraded: ProcessInfo[] = []
    for (const session of sessions.values()) {
      if (session.exited) continue
      degraded.push({
        kind: 'session',
        origin: 'shell_exec',
        sessionId: session.id,
        taskId: backgroundBySession.get(session.id) ?? null,
        pid: session.pid,
        pgid: session.pid,
        tag: session.tag,
        memberCount: 0,
        members: [],
        detached: false,
        command: session.command,
        title: session.description || session.command,
        cwd: session.cwdAbs,
        status: 'running',
        background: backgroundBySession.has(session.id),
        reason: 'foreground',
        tty: session.tty,
        startedAt: session.startedAt,
        elapsedMs: now - session.startedAt
      })
    }
    for (const group of readTerminalGroups()) {
      degraded.push({
        kind: 'session',
        origin: 'terminal',
        sessionId: null,
        taskId: null,
        pid: group.pgid,
        pgid: group.pgid,
        tag: '',
        memberCount: 0,
        members: [],
        detached: false,
        command: group.title,
        title: `终端 · ${group.title}`,
        cwd: group.cwd,
        status: 'running',
        background: false,
        reason: 'foreground',
        tty: true,
        startedAt: group.startedAt,
        elapsedMs: now - group.startedAt
      })
    }
    return degraded
  }

  const byGroup = new Map<number, PsRow[]>()
  const byTag = new Map<string, PsRow[]>()
  const tagStartedAt = new Map<string, number>()
  for (const row of ps) {
    if (row.pgid > 1) {
      const list = byGroup.get(row.pgid)
      if (list) list.push(row)
      else byGroup.set(row.pgid, [row])
    }
    if (row.tag) {
      const tagged = byTag.get(row.tag)
      if (tagged) tagged.push(row)
      else byTag.set(row.tag, [row])
      const elapsed = parseEtimeMs(row.etime)
      const known = tagStartedAt.get(row.tag) ?? 0
      if (elapsed > 0) {
        const started = now - elapsed
        if (!known || started < known) tagStartedAt.set(row.tag, started)
      }
    }
  }

  /** 组内成员（排除首领），再把逃出组、但带着同一 tag 的进程并进来。 */
  const collectMembers = (pgid: number, tag: string, excludePid: number): PsRow[] => {
    const seen = new Set<number>()
    const result: PsRow[] = []
    for (const row of byGroup.get(pgid) ?? []) {
      if (row.pid === excludePid) continue
      seen.add(row.pid)
      result.push(row)
    }
    for (const row of byTag.get(tag) ?? []) {
      if (row.pid === excludePid || seen.has(row.pid)) continue
      seen.add(row.pid)
      result.push(row)
    }
    return result
  }

  const metaByTag = new Map<string, AiGroupMeta>()
  for (const meta of aiGroups.values()) {
    if (meta.tag && !metaByTag.has(meta.tag)) metaByTag.set(meta.tag, meta)
  }

  const items: ProcessInfo[] = []
  const listedPgids = new Set<number>()

  // 一、活着的 shell_exec 会话：ps 里有这个 pid 才列
  const sessionByTag = new Map<string, ShellSession>()
  for (const session of sessions.values()) {
    const bgId = backgroundBySession.get(session.id)
    const bg = bgId ? backgroundShells.get(bgId) : undefined
    if (bg) refreshBackgroundStatus(bg)
    if (session.exited) continue
    const leader = (byGroup.get(session.pid) ?? []).find((row) => row.pid === session.pid)
    if (!leader) continue
    sessionByTag.set(session.tag, session)
    listedPgids.add(session.pid)
    const members = collectMembers(session.pid, session.tag, session.pid)
    items.push({
      kind: 'session',
      origin: 'shell_exec',
      sessionId: session.id,
      taskId: bg?.id ?? null,
      pid: session.pid,
      pgid: session.pid,
      tag: session.tag,
      memberCount: members.length,
      members: previewMembers(members),
      detached: false,
      command: session.command,
      title: session.description || clipCommand(session.command),
      cwd: session.cwdAbs,
      status: bg ? bg.status : 'running',
      background: Boolean(bg),
      reason: bg?.reason ?? 'foreground',
      tty: session.tty,
      startedAt: session.startedAt,
      elapsedMs: now - session.startedAt
    })
  }

  // 二、按 tag 收拢剩下的 进程管理器：shell 已经退出、子孙还在跑的那部分
  for (const [tag, rows] of byTag) {
    const session = sessionByTag.get(tag)
    const orphans = session ? rows.filter((row) => row.pgid !== session.pid) : rows
    if (orphans.length === 0) continue
    // pgid 上已经没人当首领（shell 早退了）时，所有孤儿都算成员，不能再拿 pgid 当 pid 排除
    const leaderRow = orphans.find((row) => row.pid === row.pgid)
    const pgidRow = leaderRow ?? orphans[0]
    const pgid = pgidRow.pgid
    if (listedPgids.has(pgid)) continue
    listedPgids.add(pgid)
    const meta = aiGroups.get(pgid) ?? metaByTag.get(tag)
    const members = leaderRow ? orphans.filter((row) => row.pid !== leaderRow.pid) : orphans
    const startedAt = meta?.startedAt ?? tagStartedAt.get(tag) ?? now
    items.push({
      kind: 'detached',
      origin: 'shell_exec',
      sessionId: null,
      taskId: meta?.taskId ?? null,
      pid: pgid,
      pgid,
      tag,
      memberCount: members.length,
      members: previewMembers(members),
      detached: true,
      command: meta?.command ?? clipCommand(pgidRow.command),
      title: meta?.description || clipCommand(pgidRow.command),
      cwd: meta?.cwd ?? '',
      status: 'running',
      background: Boolean(meta?.taskId),
      reason: 'detached',
      tty: true,
      startedAt,
      elapsedMs: now - startedAt
    })
  }

  // 三、登记过、但读不到 tag 的组（子进程清空过环境变量）：只要组里还有活人，也算
  for (const [pgid, meta] of aiGroups) {
    if (listedPgids.has(pgid)) continue
    const rows = byGroup.get(pgid)
    if (!rows || rows.length === 0) continue
    if (meta.tag && byTag.has(meta.tag)) continue
    listedPgids.add(pgid)
    const leaderRow = rows.find((row) => row.pid === pgid)
    const members = leaderRow ? rows.filter((row) => row.pid !== pgid) : rows
    items.push({
      kind: 'detached',
      origin: 'shell_exec',
      sessionId: null,
      taskId: meta.taskId,
      pid: pgid,
      pgid,
      tag: meta.tag,
      memberCount: members.length,
      members: previewMembers(members),
      detached: true,
      command: meta.command,
      title: meta.description || clipCommand(meta.command),
      cwd: meta.cwd,
      status: 'running',
      background: Boolean(meta.taskId),
      reason: 'detached',
      tty: true,
      startedAt: meta.startedAt,
      elapsedMs: now - meta.startedAt
    })
  }

  // 四、用户终端页签里的进程组：ps 里这个 pgid 还有活人才列（页签本身由终端模块管）
  for (const group of readTerminalGroups()) {
    if (group.pgid <= 1 || listedPgids.has(group.pgid)) continue
    const rows = byGroup.get(group.pgid) ?? []
    if (rows.length === 0) continue
    listedPgids.add(group.pgid)
    const leader = rows.find((row) => row.pid === group.pgid)
    const members = leader ? rows.filter((row) => row.pid !== group.pgid) : rows
    items.push({
      kind: 'session',
      origin: 'terminal',
      sessionId: null,
      taskId: null,
      pid: group.pgid,
      pgid: group.pgid,
      tag: '',
      memberCount: members.length,
      members: previewMembers(members),
      detached: false,
      command: leader ? clipCommand(leader.command) : group.title,
      title: `终端 · ${group.title}`,
      cwd: group.cwd,
      status: 'running',
      background: false,
      reason: 'foreground',
      tty: true,
      startedAt: group.startedAt,
      elapsedMs: now - group.startedAt
    })
  }

  // 五、兜底：主应用拉起的其他进程组（不依赖任何登记，顺着 ppid 一次扫出来）
  for (const [pgid, rows] of appDescendantGroups(ps)) {
    if (listedPgids.has(pgid)) continue
    const leader = rows.find((row) => row.pid === pgid)
    // 首领不在表里就不列：剩下那几个多半是别人的组尾巴
    if (!leader) continue
    listedPgids.add(pgid)
    const members = rows.filter((row) => row.pid !== pgid)
    const tag = rows.find((row) => row.tag)?.tag ?? ''
    const meta = aiGroups.get(pgid)
    const elapsed = parseEtimeMs(leader.etime)
    const startedAt = meta?.startedAt ?? (elapsed > 0 ? now - elapsed : now)
    items.push({
      kind: 'session',
      origin: tag || meta ? 'shell_exec' : 'app',
      sessionId: null,
      taskId: meta?.taskId ?? null,
      pid: pgid,
      pgid,
      tag,
      memberCount: members.length,
      members: previewMembers(members),
      detached: false,
      command: clipCommand(leader.command),
      title: meta?.description || clipCommand(leader.command),
      cwd: meta?.cwd ?? '',
      status: 'running',
      background: false,
      reason: meta?.taskId ? 'background' : 'foreground',
      tty: true,
      startedAt,
      elapsedMs: now - startedAt
    })
  }

  // 登记表顺手瘦身：组里确实没人了（ps 这一轮确认过）就丢掉
  for (const pgid of Array.from(aiGroups.keys())) {
    if (listedPgids.has(pgid)) continue
    if (byGroup.has(pgid)) continue
    aiGroups.delete(pgid)
  }

  items.sort((a, b) => b.startedAt - a.startedAt)
  return items
}

/** 展示名：`/usr/local/bin/npm run dev` → `npm run dev`，`C:\...\node.exe` 同理，过长截断。 */
function processName(command: string): string {
  const trimmed = command.trim()
  const [first, ...rest] = trimmed.split(/\s+/)
  const base = first ? first.split(/[\\/]/).pop() || first : ''
  const text = [base, ...rest].join(' ')
  return text.length > 100 ? `${text.slice(0, 100)}…` : text
}

/**
 * 进程树：从主应用 pid 顺着 ppid 递归，一行一个真实进程。
 *
 * 和 listManagedProcesses 的分工：
 * - 这里不按进程组合并，保留父子关系和 CPU / 内存，面板按它画树；
 * - 组合并那份留着做「整组结束」和残留组认领（detached）。
 *
 * 每个节点带上来源标记：shell_exec 会话、终端页签、或者只是应用拉起的普通子进程。
 */
export function managedProcessTree(): ProcessTree {
  const ps = psSnapshot()
  if (!ps) return { root: null, detached: [] }
  const now = Date.now()

  const terminalByPgid = new Map<number, TerminalGroupInfo>()
  for (const group of readTerminalGroups()) terminalByPgid.set(group.pgid, group)
  const shellByPid = new Map<number, ShellSession>()
  for (const session of sessions.values()) {
    if (!session.exited) shellByPid.set(session.pid, session)
  }

  const byPid = new Map<number, PsRow>()
  const childrenByParent = new Map<number, PsRow[]>()
  for (const row of ps) {
    byPid.set(row.pid, row)
    const list = childrenByParent.get(row.ppid)
    if (list) list.push(row)
    else childrenByParent.set(row.ppid, [row])
  }

  const build = (row: PsRow): ProcessNode => {
    const session = shellByPid.get(row.pid)
    const bgId = session ? backgroundBySession.get(session.id) : undefined
    const bg = bgId ? backgroundShells.get(bgId) : undefined
    const terminal = terminalByPgid.get(row.pgid)
    const meta = aiGroups.get(row.pgid)
    let origin: ProcessOrigin = 'app'
    if (row.tag || meta || session) origin = 'shell_exec'
    else if (terminal) origin = 'terminal'
    const elapsed = parseEtimeMs(row.etime)
    const startedAt = session?.startedAt ?? meta?.startedAt ?? terminal?.startedAt ?? 0
    return {
      pid: row.pid,
      ppid: row.ppid,
      pgid: row.pgid,
      name: processName(row.command),
      command: row.command,
      cpu: row.cpu,
      memoryKb: row.rss,
      leader: row.pid === row.pgid,
      origin,
      tag: row.tag,
      sessionId: session ? session.id : null,
      taskId: bg?.id ?? null,
      title: session?.description || terminal?.title || meta?.description,
      cwd: session?.cwdAbs || terminal?.cwd || meta?.cwd,
      elapsedMs: elapsed > 0 ? elapsed : Math.max(0, now - (startedAt || now)),
      children: (childrenByParent.get(row.pid) ?? []).map(build)
    }
  }

  const self = byPid.get(process.pid)
  return {
    root: self ? build(self) : null,
    // 组合并那份只取「逃出进程树」的行：它们的 shell 已经退出，树上根本找不到。
    // Windows 没有 tag / 进程组，「认领游离进程」这条路本来就不存在，省掉一次全表扫描。
    detached:
      process.platform === 'win32' ? [] : listManagedProcesses().filter((item) => item.detached)
  }
}

/**
 * 面板里点「结束」：
 * - 有 sessionId：和 kill_shell 同一条路径（会话的进程组 + 残留后代）
 * - 只有 pgid：首领已经没了，按组号把剩下的成员逐个补齐
 */
export async function killManagedProcess(request: ProcessKillRequest): Promise<boolean> {
  const sessionId = request.sessionId
  if (sessionId) {
    const session = sessions.get(sessionId)
    if (!session) return false
    const bgId = backgroundBySession.get(session.id)
    const bg = bgId ? backgroundShells.get(bgId) : undefined
    if (bg && bg.status === 'running') {
      bg.status = 'killed'
      bg.endedAt = Date.now()
    }
    session.kill()
    await collect(session, 300)
    terminalRegistry.remove(session.mirrorId)
    sessions.delete(session.id)
    // 组杀之后再把带 tag 的漏网进程补掉（Windows 读不到别的进程的环境，没这条路）
    if (process.platform !== 'win32') {
      for (const row of psSnapshot() ?? []) {
        if (row.tag !== session.tag) continue
        try {
          process.kill(row.pid, 'SIGKILL')
        } catch {
          // 已经跟着组杀一起没了
        }
      }
    }
    return true
  }

  const pgid = request.pgid
  // 只要 pid：叶子节点自己杀，别动整组（比如 Electron 的 gpu-process 这类）
  if (!pgid && request.pid && request.pid > 1) {
    try {
      process.kill(request.pid, 'SIGKILL')
      return true
    } catch {
      return false
    }
  }
  if (!pgid || pgid <= 1) return false
  // Windows：pgid 就是组首领的 pid（见 assignWindowsGroups），按树杀
  if (process.platform === 'win32') {
    const ok = taskkillTree(pgid)
    if (ok) aiGroups.delete(pgid)
    return ok
  }
  const tag = request.tag ?? ''
  const members = (psSnapshot() ?? []).filter(
    (row) => row.pgid === pgid || (tag && row.tag === tag)
  )
  try {
    process.kill(-pgid, 'SIGKILL')
  } catch {
    // 组可能已经不在了
  }
  for (const member of members) {
    try {
      process.kill(member.pid, 'SIGKILL')
    } catch {
      // 跟着组一起没了
    }
  }
  aiGroups.delete(pgid)
  return true
}

/** 测试用：列出后台任务与会话，不做任何清理。 */
export function shellTestState(): {
  sessions: number
  background: Array<{ id: string; status: string; reason: string; chars: number }>
} {
  return {
    sessions: sessions.size,
    background: Array.from(backgroundShells.values()).map((bg) => {
      refreshBackgroundStatus(bg)
      return {
        id: bg.id,
        status: bg.status,
        reason: bg.reason,
        chars: bg.session.recent.length
      }
    })
  }
}

/**
 * 跨模块副本共享进程表。
 *
 * 打包/测试加载器都可能让 shell.ts 出现两份：一份持有真正 spawn 出来的会话，
 * 另一份是空表。IPC 一旦读到空的那份，面板就永远显示 0 条。用 globalThis 上的
 * Symbol 挂一份桥，谁先加载谁登记，后来者复用。
 */
export interface ProcessManagerBridge {
  tree(): ProcessTree
  kill(request: ProcessKillRequest): Promise<boolean>
}

const AI_PROCESS_BRIDGE_KEY = Symbol.for('everycode.processManagerBridge')

function publishProcessManagerBridge(): void {
  const bag = globalThis as unknown as Record<symbol, ProcessManagerBridge | undefined>
  if (bag[AI_PROCESS_BRIDGE_KEY]) return
  bag[AI_PROCESS_BRIDGE_KEY] = {
    tree: () => managedProcessTree(),
    kill: (request) => killManagedProcess(request)
  }
}

publishProcessManagerBridge()
