import { app, BrowserWindow, ipcMain, webContents, type WebContents } from 'electron'
import type { IPty } from 'node-pty'
import { setTerminalGroupsProvider } from '../loop/tool/builtin/lib/processSources'
import { setRegistryBridge, terminalRegistry } from './session'
import { connectSshProfile } from '../ssh'
import {
  buildShellEnv,
  killPtyTree,
  resolveCwd,
  resolveShell,
  type ShellSpec
} from '../loop/tool/builtin/lib/shellSpec'
import {
  TERMINAL_DEFAULT_COLS,
  TERMINAL_DEFAULT_ROWS,
  TERMINAL_MAX_DIMENSION,
  TerminalChannel,
  type TerminalAttachRequest,
  type TerminalAvailability,
  type TerminalCreateRequest,
  type TerminalCreateResult,
  type TerminalDataEvent,
  type TerminalExitEvent,
  type TerminalSessionInfo
} from '../../shared/terminal'

/**
 * 终端的 IPC 侧。会话本体全部住在 terminalRegistry（./session）里：用户页签、
 * AI 的 shell_exec 会话、SSH 远程会话是同一张表里的三种 origin，页签、回放、
 * 写入校验、上限淘汰只有一套实现。
 *
 * 本模块只做三件事：把 node-pty（本地 shell）和 ssh2（远程会话）接进注册表；
 * 承载渲染层的 create/attach/list/write/resize/kill IPC；把注册表事件广播到窗口。
 */

type NodePty = typeof import('node-pty')

let ptyModule: NodePty | null = null
let ptyError = ''
let ptyProbed = false
let registered = false

/** node-pty 是原生模块，加载失败不能让整个应用起不来：捕获起来转成「终端不可用」。 */
function loadPty(): NodePty | null {
  if (ptyProbed) return ptyModule
  ptyProbed = true
  try {
    // 主进程产物是 CJS，这里必须动态 require：顶层 import 失败会连累整个应用启动。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ptyModule = require('node-pty') as NodePty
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

function clampDimension(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? Math.floor(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(parsed, 1), TERMINAL_MAX_DIMENSION)
}

function ownerOf(id: number): WebContents | null {
  const wc = webContents.fromId(id)
  if (!wc || wc.isDestroyed()) return null
  return wc
}

/**
 * 广播到所有窗口：AI / SSH 会话本来就没有固定宿主；用户会话也一样——面板弹成
 * 独立窗口后渲染进程换了，输出必须继续送到新窗口，否则那边只有一片空白。
 * 同一个会话理论上可能同时被两个窗口接上，那时两边都会收到数据、各自显示，
 * 行为和「镜像」一致，不会互相破坏。
 */
function broadcastAll(
  channel: string,
  payload: TerminalDataEvent | TerminalExitEvent | { reason: string }
): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(channel, payload)
  }
}

/** 把广播通道交给注册表：会话增删/输出/退出的事件都从那里统一发出。 */
setRegistryBridge({
  broadcast: (channel, payload) => broadcastAll(channel, payload as never),
  notifyOwner: (ownerId) => {
    const target = ownerOf(ownerId)
    target?.send(TerminalChannel.changed, { reason: 'changed' })
  }
})

function describeAvailability(): TerminalAvailability {
  const shell = resolveShell()
  const pty = loadPty()
  return {
    available: pty !== null,
    reason: pty ? undefined : ptyFailureReason(),
    platform: process.platform,
    shellPath: shell.file,
    shellLabel: shell.label,
    fallbackCwd: resolveCwd(undefined)
  }
}

function readCreateRequest(raw: unknown): TerminalCreateRequest {
  if (raw === null || raw === undefined) return {}
  if (typeof raw !== 'object') throw new Error('终端参数必须是对象')
  const request = raw as Record<string, unknown>
  if (request.cwd !== undefined && typeof request.cwd !== 'string') {
    throw new Error('终端工作目录必须是字符串')
  }
  if (request.sshProfileId !== undefined && typeof request.sshProfileId !== 'string') {
    throw new Error('sshProfileId 必须是字符串')
  }
  return {
    cwd: typeof request.cwd === 'string' ? request.cwd : undefined,
    cols: clampDimension(request.cols, TERMINAL_DEFAULT_COLS),
    rows: clampDimension(request.rows, TERMINAL_DEFAULT_ROWS),
    sshProfileId: typeof request.sshProfileId === 'string' ? request.sshProfileId : undefined
  }
}

function notifyOwnerChanged(ownerId: number): void {
  const target = ownerOf(ownerId)
  target?.send(TerminalChannel.changed, { reason: 'changed' })
}

function infoFor(id: string): TerminalSessionInfo {
  const info = terminalRegistry.listAll().find((item) => item.id === id)
  if (!info) throw new Error('终端会话不存在或已退出')
  return info
}

/** 本地 shell 会话：pty 直接进注册表。 */
function createLocalSession(owner: WebContents, request: TerminalCreateRequest): TerminalCreateResult {
  const pty = loadPty()
  if (!pty) throw new Error(ptyFailureReason())
  if (!owner || owner.isDestroyed()) throw new Error('终端宿主窗口已关闭')

  const shell = resolveShell()
  const cwd = resolveCwd(request.cwd)
  const cols = request.cols ?? TERMINAL_DEFAULT_COLS
  const rows = request.rows ?? TERMINAL_DEFAULT_ROWS
  watchOwner(owner.id)

  // 页签即会话：每次 create 都起一个新 shell，同目录内自动编号。
  const title = terminalRegistry.titleFor(owner.id, cwd, shell.label)

  const proc: IPty = pty.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: buildShellEnv()
  })

  const session = terminalRegistry.create({
    origin: 'user',
    title,
    cwd,
    shell: shell.label,
    cols,
    rows,
    ownerId: owner.id,
    proc: {
      pid: proc.pid,
      write: (data) => {
        try {
          proc.write(data)
        } catch {
          // 进程在写入瞬间退出，忽略
        }
      },
      resize: (nextCols, nextRows) => {
        try {
          proc.resize(nextCols, nextRows)
        } catch {
          // Windows 上 ConPTY 在会话刚启动时可能 resize 失败，下一次再试
        }
      },
      kill: () => {
        // 只杀 shell 会留下它的子孙（npm run dev → node），进程组一起带走
        killPtyTree(proc)
      }
    }
  })

  proc.onData((chunk) => terminalRegistry.ingest(session.id, chunk))
  proc.onExit(({ exitCode }) => {
    terminalRegistry.markExit(session.id, typeof exitCode === 'number' ? exitCode : 0)
  })

  return { info: infoFor(session.id), replay: '' }
}

/** SSH 远程会话：ssh2 流包装成 PtyLike 进注册表，页签/工具与本地 shell 同一套。 */
async function createSshSession(
  owner: WebContents,
  request: TerminalCreateRequest
): Promise<TerminalCreateResult> {
  if (!owner || owner.isDestroyed()) throw new Error('终端宿主窗口已关闭')
  const profileId = request.sshProfileId
  if (!profileId) throw new Error('缺少 SSH 服务器')
  const cols = request.cols ?? TERMINAL_DEFAULT_COLS
  const rows = request.rows ?? TERMINAL_DEFAULT_ROWS
  watchOwner(owner.id)

  const connected = await connectSshProfile(profileId, cols, rows, {
    onData: (id, chunk) => terminalRegistry.ingest(id, chunk),
    onExit: (id, code) => terminalRegistry.markExit(id, code)
  })

  const remote = `${connected.profile.username}@${connected.profile.host}`
  const title = terminalRegistry.titleFor(owner.id, remote, connected.profile.name)

  const session = terminalRegistry.create({
    id: connected.sessionId,
    origin: 'ssh',
    title,
    cwd: remote,
    shell: 'SSH',
    remote,
    cols,
    rows,
    ownerId: owner.id,
    proc: connected.proc
  })

  connected.start()
  notifyOwnerChanged(owner.id)
  return { info: infoFor(session.id), replay: '' }
}

function createSession(
  owner: WebContents,
  raw: unknown
): TerminalCreateResult | Promise<TerminalCreateResult> {
  const request = readCreateRequest(raw)
  if (request.sshProfileId) return createSshSession(owner, request)
  return createLocalSession(owner, request)
}

function readAttachRequest(raw: unknown): TerminalAttachRequest {
  if (raw === null || raw === undefined) throw new Error('终端会话 id 无效')
  if (typeof raw !== 'string' && typeof raw !== 'object') throw new Error('终端会话 id 无效')
  if (typeof raw === 'string') return { id: raw }
  const request = raw as Record<string, unknown>
  if (typeof request.id !== 'string' || !request.id.trim()) throw new Error('终端会话 id 无效')
  return {
    id: request.id,
    cols:
      request.cols === undefined ? undefined : clampDimension(request.cols, TERMINAL_DEFAULT_COLS),
    rows:
      request.rows === undefined ? undefined : clampDimension(request.rows, TERMINAL_DEFAULT_ROWS)
  }
}

/**
 * 接上一个已有会话：切页签、重新打开面板都走这里，把历史输出一起交回去。
 * AI 会话退出后记录保留在注册表里，attach 仍能查看历史；user/ssh 退出即删除。
 */
function attachSession(owner: WebContents, raw: unknown): TerminalCreateResult {
  const request = readAttachRequest(raw)
  const record = terminalRegistry.get(request.id)
  if (!record) throw new Error('终端会话不存在或已退出')
  void owner
  if (request.cols && request.rows) terminalRegistry.resize(request.id, request.cols, request.rows)
  return { info: infoFor(request.id), replay: record.buffer }
}

/** 列出所有会话（含 AI / SSH，含已退出的 AI 记录）：页面重开/切视图/弹独立窗口时恢复页签。 */
function listSessions(owner: WebContents): TerminalSessionInfo[] {
  void owner
  return terminalRegistry.listAll()
}

function writeInput(id: unknown, data: unknown): void {
  if (typeof data !== 'string' || typeof id !== 'string' || !id.trim()) return
  try {
    terminalRegistry.write(id, data, 'user')
  } catch {
    // 会话已关闭 / 只读页签：静默丢弃，不打断用户输入
  }
}

function watchOwner(ownerId: number): void {
  const wc = ownerOf(ownerId)
  if (!wc) return
  // webContents 销毁时收掉它名下的用户会话；once 重复注册无害
  wc.once('destroyed', () => {
    terminalRegistry.killAllForOwner(ownerId)
  })
}

export function registerTerminal(): void {
  if (registered) return
  registered = true

  // 把用户页签交给「进程管理器」：用户在终端里跑的 dev server 也要能看见、能结束。
  // 走 processSources 的全局 Symbol 登记，避免 shell.ts 被打包成多份后读到空表。
  // SSH 会话没有本地进程组，不登记，避免误杀本地进程树。
  setTerminalGroupsProvider(() =>
    terminalRegistry
      .listAll()
      .filter((info) => info.origin === 'user' && !info.exited)
      .map((info) => {
        const record = terminalRegistry.get(info.id)
        return {
          pgid: record?.proc.pid ?? 0,
          title: info.title,
          cwd: info.cwd,
          startedAt: info.createdAt
        }
      })
      .filter((group) => group.pgid > 0)
  )

  ipcMain.handle(TerminalChannel.availability, () => describeAvailability())

  ipcMain.handle(TerminalChannel.create, (event, raw: unknown) => createSession(event.sender, raw))

  ipcMain.handle(TerminalChannel.attach, (event, raw: unknown) => attachSession(event.sender, raw))

  ipcMain.handle(TerminalChannel.list, (event) => listSessions(event.sender))

  ipcMain.handle(TerminalChannel.kill, (_event, rawId: unknown) => {
    if (typeof rawId !== 'string' || !rawId.trim()) throw new Error('终端会话 id 无效')
    terminalRegistry.kill(rawId)
  })

  // 输入与尺寸是高频操作，走 send，省掉一次来回。
  ipcMain.on(TerminalChannel.write, (_event, rawId: unknown, data: unknown) => {
    writeInput(rawId, data)
  })

  ipcMain.on(TerminalChannel.resize, (_event, rawId: unknown, cols: unknown, rows: unknown) => {
    if (typeof rawId !== 'string' || !rawId) return
    try {
      terminalRegistry.resize(
        rawId,
        clampDimension(cols, TERMINAL_DEFAULT_COLS),
        clampDimension(rows, TERMINAL_DEFAULT_ROWS)
      )
    } catch {
      // 会话已关闭：静默丢弃
    }
  })

  // 渲染层切页签时上报激活会话：shell_exec({ session_id: 'active' }) 默认操作它。
  ipcMain.on(TerminalChannel.active, (_event, rawId: unknown) => {
    terminalRegistry.setActiveTerminalId(typeof rawId === 'string' && rawId ? rawId : null)
  })
  ipcMain.handle(TerminalChannel.getActive, () => terminalRegistry.getActiveTerminalId())

  app.once('before-quit', () => terminalRegistry.killAll())
}

/** 测试用：拿到当前会话快照，确认清理逻辑没有漏。 */
export function terminalSessionCount(): number {
  return terminalRegistry.countAll()
}

/** 测试用：会话列表（含 AI / SSH）。 */
export function terminalSessionListForTest(): TerminalSessionInfo[] {
  return terminalRegistry.listAll()
}

/** 测试用：某个会话已有的历史输出，用来确认画面确实收到了数据。 */
export function terminalSessionReplay(id: string): string {
  return terminalRegistry.replayForTest(id)
}

/** 测试用：shell 解析结果。 */
export function terminalShellSpec(): ShellSpec {
  return resolveShell()
}

/** 测试用：把工作目录解析逻辑暴露出来。 */
export function terminalResolveCwd(input?: string): string {
  return resolveCwd(input)
}
