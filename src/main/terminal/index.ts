import { app, ipcMain, webContents, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import type { IPty } from 'node-pty'
import { setTerminalGroupsProvider } from '../loop/tool/builtin/lib/processSources'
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
  TERMINAL_MAX_SESSIONS,
  TERMINAL_REPLAY_LIMIT,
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
 * 终端的主进程侧。
 *
 * 选型用官方 microsoft/node-pty：它是 N-API 插件，同一个二进制在不同 Electron /
 * Node 版本之间通用，省掉每次升级 Electron 都要重新编译的麻烦。三端行为分别是：
 * - macOS / Linux：fork 一个 pty，走 spawn-helper，和系统终端等价
 * - Windows：ConPTY（Win10 1809 起），没有 ConPTY 的老系统会直接报错
 *
 * 会话由创建它的窗口独占，并且常驻：关掉弹窗、切走视图都不杀进程，重新打开时
 * 靠 attach + 历史输出接上（目录里跑的 npm run dev 不会被带走）。
 * 同一个目录可以开多个页签，每个页签是一个独立的 pty，只有窗口销毁、显式 kill、
 * 或超出上限被淘汰时才真正杀进程。
 */

type NodePty = typeof import('node-pty')

let ptyModule: NodePty | null = null
let ptyError = ''
let ptyProbed = false
let registered = false

interface Session {
  id: string
  proc: IPty
  ownerId: number
  shell: string
  /** 页签标题，同目录内自动编号 */
  title: string
  cwd: string
  cols: number
  rows: number
  alive: boolean
  /** 创建时间，超出上限时用来挑最老的那个淘汰 */
  createdAt: number
  /** 历史输出尾巴：面板重开或换视图回来时靠它恢复画面 */
  buffer: string
  /** 输出攒一小会儿再发，密集输出时 IPC 次数能少一个量级 */
  pending: string
  flushTimer: ReturnType<typeof setTimeout> | null
}

const sessions = new Map<string, Session>()
const owners = new Set<number>()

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

function send(
  ownerId: number,
  channel: string,
  payload: TerminalDataEvent | TerminalExitEvent
): void {
  const wc = ownerOf(ownerId)
  if (!wc) return
  wc.send(channel, payload)
}

function flush(session: Session): void {
  if (session.flushTimer) {
    clearTimeout(session.flushTimer)
    session.flushTimer = null
  }
  if (!session.pending) return
  const data = session.pending
  session.pending = ''
  send(session.ownerId, TerminalChannel.data, { id: session.id, data })
}

function queue(session: Session, chunk: string): void {
  session.pending += chunk
  // 攒 16ms 再发；一次性刷太多会把渲染层的写入也拖慢。
  if (session.flushTimer) return
  session.flushTimer = setTimeout(() => {
    session.flushTimer = null
    flush(session)
  }, 16)
}

function appendBuffer(session: Session, chunk: string): void {
  session.buffer += chunk
  // 只留尾巴：终端里真正有用的是最近的输出，80 万字符已经够翻好几屏。
  const extra = session.buffer.length - TERMINAL_REPLAY_LIMIT * 4
  if (extra > 0) session.buffer = session.buffer.slice(extra)
}

/** 同目录页签自动编号：zsh、zsh 2、zsh 3…（已退出的标题不回填，避免重名撞车）。 */
function titleFor(ownerId: number, cwd: string, shellLabel: string): string {
  const used = new Set<string>()
  for (const session of sessions.values()) {
    if (session.ownerId !== ownerId || session.cwd !== cwd || !session.alive) continue
    used.add(session.title)
  }
  if (!used.has(shellLabel)) return shellLabel
  let index = 2
  while (used.has(`${shellLabel} ${index}`)) index += 1
  return `${shellLabel} ${index}`
}

function infoOf(session: Session): TerminalSessionInfo {
  return {
    id: session.id,
    title: session.title,
    shell: session.shell,
    cwd: session.cwd,
    cols: session.cols,
    rows: session.rows,
    createdAt: session.createdAt
  }
}

/**
 * 超出上限时淘汰最老的一个，保证还能开新目录，而不是一句「数量已达上限」。
 */
function evictOldest(ownerId: number): void {
  let oldest: Session | null = null
  for (const session of sessions.values()) {
    if (session.ownerId !== ownerId) continue
    if (!oldest || session.createdAt < oldest.createdAt) oldest = session
  }
  if (oldest) disposeSession(oldest)
}

/** 会话数量变了就告诉窗口一声，后台面板/角标靠这个实时刷新。 */
function notifyChanged(ownerId: number): void {
  const target = webContents.fromId(ownerId)
  if (!target || target.isDestroyed()) return
  target.send(TerminalChannel.changed, { reason: 'changed' })
}

function countForOwner(ownerId: number): number {
  let count = 0
  for (const session of sessions.values()) {
    if (session.ownerId === ownerId) count += 1
  }
  return count
}

function disposeSession(session: Session): void {
  flush(session)
  session.alive = false
  sessions.delete(session.id)
  notifyChanged(session.ownerId)
  // 连同 shell 拉起的子孙一起结束：只杀 shell 会留下 npm / node 占着端口
  killPtyTree(session.proc)
}

function killAll(): void {
  for (const session of Array.from(sessions.values())) disposeSession(session)
  owners.clear()
}

function watchOwner(ownerId: number): void {
  if (owners.has(ownerId)) return
  owners.add(ownerId)
  const wc = ownerOf(ownerId)
  wc?.once('destroyed', () => {
    owners.delete(ownerId)
    for (const session of Array.from(sessions.values())) {
      if (session.ownerId === ownerId) disposeSession(session)
    }
  })
}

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
  return {
    cwd: typeof request.cwd === 'string' ? request.cwd : undefined,
    cols: clampDimension(request.cols, TERMINAL_DEFAULT_COLS),
    rows: clampDimension(request.rows, TERMINAL_DEFAULT_ROWS)
  }
}

function createSession(owner: WebContents, raw: unknown): TerminalCreateResult {
  const pty = loadPty()
  if (!pty) throw new Error(ptyFailureReason())
  if (!owner || owner.isDestroyed()) throw new Error('终端宿主窗口已关闭')

  const request = readCreateRequest(raw)
  const shell = resolveShell()
  const cwd = resolveCwd(request.cwd)
  const cols = request.cols ?? TERMINAL_DEFAULT_COLS
  const rows = request.rows ?? TERMINAL_DEFAULT_ROWS
  watchOwner(owner.id)

  // 页签即会话：每次 create 都起一个新 shell，同目录内自动编号。
  const title = titleFor(owner.id, cwd, shell.label)

  if (countForOwner(owner.id) >= TERMINAL_MAX_SESSIONS) evictOldest(owner.id)

  const proc = pty.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: buildShellEnv()
  })

  const session: Session = {
    id: randomUUID(),
    proc,
    ownerId: owner.id,
    shell: shell.label,
    title,
    cwd,
    cols,
    rows,
    alive: true,
    createdAt: Date.now(),
    buffer: '',
    pending: '',
    flushTimer: null
  }
  sessions.set(session.id, session)
  notifyChanged(owner.id)

  proc.onData((chunk) => {
    if (!session.alive) return
    appendBuffer(session, chunk)
    queue(session, chunk)
  })

  proc.onExit(({ exitCode, signal }) => {
    const wasAlive = session.alive
    session.alive = false
    sessions.delete(session.id)
    flush(session)
    if (!wasAlive) return
    send(session.ownerId, TerminalChannel.exit, {
      id: session.id,
      exitCode: typeof exitCode === 'number' ? exitCode : 0,
      signal: typeof signal === 'number' ? signal : undefined
    })
  })

  return { info: infoOf(session), replay: '' }
}

function readAttachRequest(raw: unknown): TerminalAttachRequest {
  if (raw === null || raw === undefined) throw new Error('终端会话 id 无效')
  if (typeof raw === 'string') return { id: raw }
  if (typeof raw !== 'object') throw new Error('终端参数必须是对象')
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

/** 接上一个已有会话：切页签、重新打开面板都走这里，把历史输出一起交回去。 */
function attachSession(owner: WebContents, raw: unknown): TerminalCreateResult {
  const request = readAttachRequest(raw)
  const session = sessions.get(request.id)
  if (!session || !session.alive) throw new Error('终端会话不存在或已退出')
  if (!owner || owner.isDestroyed() || session.ownerId !== owner.id) {
    throw new Error('终端会话不属于当前窗口')
  }
  if (request.cols && request.rows) resizeSession(session, request.cols, request.rows)
  flush(session)
  return { info: infoOf(session), replay: session.buffer }
}

/** 列出本窗口还活着的会话：页面重开/切视图回来时用它恢复页签。 */
function listSessions(owner: WebContents): TerminalSessionInfo[] {
  if (!owner || owner.isDestroyed()) return []
  return Array.from(sessions.values())
    .filter((session) => session.ownerId === owner.id && session.alive)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(infoOf)
}

function sessionFor(rawId: unknown): Session {
  if (typeof rawId !== 'string' || !rawId.trim()) throw new Error('终端会话 id 无效')
  const session = sessions.get(rawId)
  if (!session) throw new Error('终端会话不存在或已退出')
  return session
}

function writeInput(id: unknown, data: unknown): void {
  if (typeof data !== 'string') return
  const session = sessionFor(id)
  if (!session.alive) return
  try {
    session.proc.write(data)
  } catch {
    // 进程在写入瞬间退出，忽略
  }
}

function resizeSession(session: Session, cols: number, rows: number): void {
  const nextCols = clampDimension(cols, session.cols)
  const nextRows = clampDimension(rows, session.rows)
  if (nextCols === session.cols && nextRows === session.rows) return
  session.cols = nextCols
  session.rows = nextRows
  try {
    session.proc.resize(nextCols, nextRows)
  } catch {
    // Windows 上 ConPTY 在会话刚启动时可能 resize 失败，下一次再试
  }
}

function resize(id: unknown, cols: unknown, rows: unknown): void {
  const session = sessionFor(id)
  resizeSession(session, Number(cols), Number(rows))
}

/** 关闭会话：IPC 的 kill 和测试都走这里。 */
export function killTerminalSession(rawId: unknown): void {
  disposeSession(sessionFor(rawId))
}

export function registerTerminal(): void {
  if (registered) return
  registered = true

  // 把本模块的页签交给「进程管理器」：用户在终端里跑的 dev server 也要能看见、能结束。
  // 走 processSources 的全局 Symbol 登记，避免 shell.ts 被打包成多份后读到空表。
  setTerminalGroupsProvider(() =>
    Array.from(sessions.values())
      .filter((session) => session.alive)
      .map((session) => ({
        pgid: session.proc.pid,
        title: session.title,
        cwd: session.cwd,
        startedAt: session.createdAt
      }))
  )

  ipcMain.handle(TerminalChannel.availability, () => describeAvailability())

  ipcMain.handle(TerminalChannel.create, (event, raw: unknown) => createSession(event.sender, raw))

  ipcMain.handle(TerminalChannel.attach, (event, raw: unknown) => attachSession(event.sender, raw))

  ipcMain.handle(TerminalChannel.list, (event) => listSessions(event.sender))

  ipcMain.handle(TerminalChannel.kill, (_event, rawId: unknown) => killTerminalSession(rawId))

  // 输入与尺寸是高频操作，走 send，省掉一次来回。
  ipcMain.on(TerminalChannel.write, (_event, rawId: unknown, data: unknown) => {
    try {
      writeInput(rawId, data)
    } catch {
      // 会话已关闭：静默丢弃，不打断用户输入
    }
  })

  ipcMain.on(TerminalChannel.resize, (_event, rawId: unknown, cols: unknown, rows: unknown) => {
    try {
      resize(rawId, cols, rows)
    } catch {
      // 同上
    }
  })

  app.once('before-quit', killAll)
}

/** 测试用：拿到当前会话快照，确认清理逻辑没有漏。 */
export function terminalSessionCount(): number {
  return sessions.size
}

/** 测试用：会话列表（含 AI 收编进来的那些）。 */
export function terminalSessionListForTest(): TerminalSessionInfo[] {
  return Array.from(sessions.values()).map(infoOf)
}

/** 测试用：某个会话已有的历史输出，用来确认画面确实收到了数据。 */
export function terminalSessionReplay(id: string): string {
  return sessions.get(id)?.buffer ?? ''
}

/** 测试用：shell 解析结果。 */
export function terminalShellSpec(): ShellSpec {
  return resolveShell()
}

/** 测试用：把工作目录解析逻辑暴露出来。 */
export function terminalResolveCwd(input?: string): string {
  return resolveCwd(input)
}
