import { randomUUID } from 'crypto'
import {
  TERMINAL_MAX_SESSIONS,
  TERMINAL_REPLAY_LIMIT,
  TerminalChannel,
  type TerminalSessionInfo
} from '../../shared/terminal'

/**
 * 终端会话注册表：全应用唯一的 pty 会话所有者。
 *
 * 用户终端页签、AI 的 shell_exec 会话、SSH 远程会话都是这里的一种会话
 * （origin: user / ai / ssh）。回放缓冲、输出批、广播、写入校验、上限淘汰
 * 各只有一份实现——调用方（main/terminal 的 IPC、shell.ts 的 AI 会话、
 * ssh 模块）只负责把自己的 proc 接进来，不允许自建第二套会话管理。
 *
 * PtyLike 是刻意收窄的接口：只有 write/resize/kill。onData/onExit 由创建方
 * 自己挂在真实 pty 上，然后调 ingest()/markExit() 喂进注册表——AI 会话的
 * proc 是 shell.ts 给的委托包装（真实 pty 在它手里），本地/SSH 会话的 proc
 * 是真正的 pty/ssh2 流，注册表不关心差别。
 */

export type SessionOrigin = 'user' | 'ai' | 'ssh'

export interface PtyLike {
  pid: number
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

export interface RegistryCreateOptions {
  /** 不传就生成 uuid；AI 会话用 ai-<sessionId> 固定 id */
  id?: string
  origin: SessionOrigin
  title: string
  /** user 会话是本地目录；ai/ssh 可以是任意展示标识 */
  cwd: string
  /** 展示名：user 缺省 shell 名，AI 固定 'AI'，SSH 固定 'SSH' */
  shell?: string
  /** ssh 会话的 user@host */
  remote?: string
  description?: string
  cols?: number
  rows?: number
  createdAt?: number
  /** user 会话的宿主窗口 webContents id */
  ownerId?: number
  /** 只约束「用户键盘」；AI 工具写入不受它限制。缺省 true */
  userWritable?: boolean
  proc: PtyLike
  /** 登记时已有的输出（AI 会话转后台前产生的那段），直接进 buffer 不广播 */
  seed?: string
}

export interface RegistrySession {
  id: string
  origin: SessionOrigin
  title: string
  cwd: string
  shell: string
  remote?: string
  description?: string
  cols: number
  rows: number
  createdAt: number
  ownerId?: number
  userWritable: boolean
  alive: boolean
  exited: boolean
  exitCode: number | null
  proc: PtyLike
  buffer: string
  pending: string
  flushTimer: ReturnType<typeof setTimeout> | null
}

interface RegistryBridge {
  broadcast(channel: string, payload: unknown): void
  /** user 会话的宿主窗口专属通知（角标刷新） */
  notifyOwner(ownerId: number): void
}

let bridge: RegistryBridge | null = null

/** main/terminal 在模块装载时注入广播通道；没注入前注册照常工作，只是不发事件。 */
export function setRegistryBridge(value: RegistryBridge): void {
  bridge = value
}

const sessions = new Map<string, RegistrySession>()

let activeTerminalId: string | null = null

function notifyAll(): void {
  bridge?.broadcast(TerminalChannel.changed, { reason: 'changed' })
}

function notifyOwner(ownerId: number): void {
  bridge?.notifyOwner(ownerId)
}

function flush(session: RegistrySession): void {
  if (session.flushTimer) {
    clearTimeout(session.flushTimer)
    session.flushTimer = null
  }
  if (!session.pending) return
  const data = session.pending
  session.pending = ''
  bridge?.broadcast(TerminalChannel.data, { id: session.id, data })
}

function queue(session: RegistrySession, chunk: string): void {
  session.pending += chunk
  // 攒 16ms 再发；一次性刷太多会把渲染层的写入也拖慢。
  if (session.flushTimer) return
  session.flushTimer = setTimeout(() => {
    session.flushTimer = null
    flush(session)
  }, 16)
}

function appendBuffer(session: RegistrySession, chunk: string): void {
  session.buffer += chunk
  // 只留尾巴：终端里真正有用的是最近的输出，80 万字符已经够翻好几屏。
  const extra = session.buffer.length - TERMINAL_REPLAY_LIMIT * 4
  if (extra > 0) session.buffer = session.buffer.slice(extra)
}

function countForOwner(ownerId: number): number {
  let count = 0
  for (const session of sessions.values()) {
    if (session.origin === 'user' && session.ownerId === ownerId && session.alive) count += 1
  }
  return count
}

/** 超出上限时淘汰最老的用户会话，保证还能开新目录，而不是拒绝新建。 */
function evictOldestUser(ownerId: number): void {
  let oldest: RegistrySession | null = null
  for (const session of sessions.values()) {
    if (session.origin !== 'user' || session.ownerId !== ownerId) continue
    if (!oldest || session.createdAt < oldest.createdAt) oldest = session
  }
  if (oldest) terminalRegistry.kill(oldest.id)
}

/** 同目录页签自动编号：zsh、zsh 2、zsh 3…（活会话才参与编号）。 */
function titleFor(ownerId: number, cwd: string, shellLabel: string): string {
  const used = new Set<string>()
  for (const session of sessions.values()) {
    if (session.origin !== 'user') continue
    if (session.ownerId !== ownerId || session.cwd !== cwd || !session.alive) continue
    used.add(session.title)
  }
  if (!used.has(shellLabel)) return shellLabel
  let index = 2
  while (used.has(`${shellLabel} ${index}`)) index += 1
  return `${shellLabel} ${index}`
}

function infoOf(session: RegistrySession): TerminalSessionInfo {
  if (session.origin === 'ai') {
    return {
      id: session.id,
      title: session.title,
      // shell 字段对外是「展示名」；AI 页签统一标成 AI，前端据此加角标
      shell: 'AI',
      cwd: session.cwd,
      cols: session.cols,
      rows: session.rows,
      createdAt: session.createdAt,
      origin: 'ai',
      kind: 'local',
      readonly: true,
      description: session.description,
      exited: !session.alive
    }
  }
  return {
    id: session.id,
    title: session.title,
    shell: session.shell,
    cwd: session.cwd,
    cols: session.cols,
    rows: session.rows,
    createdAt: session.createdAt,
    origin: session.origin,
    kind: session.origin === 'ssh' ? 'ssh' : 'local',
    remote: session.remote,
    exited: !session.alive && session.origin === 'ssh' ? true : undefined
  }
}

export const terminalRegistry = {
  create(options: RegistryCreateOptions): RegistrySession {
    const id = options.id ?? randomUUID()
    const existing = sessions.get(id)
    if (existing) return existing
    if (options.origin === 'user' && options.ownerId) {
      if (countForOwner(options.ownerId) >= TERMINAL_MAX_SESSIONS) evictOldestUser(options.ownerId)
    }
    const session: RegistrySession = {
      id,
      origin: options.origin,
      title: options.title,
      cwd: options.cwd,
      shell: options.shell ?? (options.origin === 'ai' ? 'AI' : options.origin === 'ssh' ? 'SSH' : 'shell'),
      remote: options.remote,
      description: options.description,
      cols: options.cols ?? 120,
      rows: options.rows ?? 30,
      createdAt: options.createdAt ?? Date.now(),
      ownerId: options.ownerId,
      userWritable: options.userWritable ?? true,
      alive: true,
      exited: false,
      exitCode: null,
      proc: options.proc,
      buffer: '',
      pending: '',
      flushTimer: null
    }
    sessions.set(id, session)
    if (options.seed) appendBuffer(session, options.seed)
    if (options.origin === 'user' && options.ownerId) notifyOwner(options.ownerId)
    else notifyAll()
    return session
  },

  /** 输出进注册表的唯一入口：追加回放缓冲 + 批量广播。会话不存在时静默丢弃。 */
  ingest(id: string, chunk: string): void {
    const session = sessions.get(id)
    if (!session || !session.alive || !chunk) return
    appendBuffer(session, chunk)
    queue(session, chunk)
  },

  /** 进程退出。user/ssh 记录随即删除（页签随 exit 事件清理）；ai 记录保留供查看。 */
  markExit(id: string, exitCode: number): void {
    const session = sessions.get(id)
    if (!session || !session.alive) return
    flush(session)
    session.alive = false
    session.exited = true
    session.exitCode = exitCode
    if (activeTerminalId === id) activeTerminalId = null
    bridge?.broadcast(TerminalChannel.exit, { id, exitCode })
    if (session.origin === 'ai') {
      notifyAll()
      return
    }
    sessions.delete(id)
    if (session.origin === 'user' && session.ownerId) notifyOwner(session.ownerId)
    else notifyAll()
  },

  /** 显式移除（AI 会话过期清理 / kill 后的收尾）。幂等；id 为空直接忽略。 */
  remove(id: string | undefined | null): void {
    if (!id) return
    const session = sessions.get(id)
    if (!session) return
    flush(session)
    if (session.flushTimer) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
    sessions.delete(id)
    if (activeTerminalId === id) activeTerminalId = null
    notifyAll()
  },

  /**
   * 写入。source=user 只写给 userWritable 的会话（AI 镜像页签的键盘输入被拒）；
   * source=ai 是工具通道，本地、SSH、AI 自己的会话都能写。
   */
  write(id: string, data: string, source: 'user' | 'ai'): void {
    const session = sessions.get(id)
    if (!session) throw new Error('终端会话不存在或已退出')
    if (!session.alive) throw new Error('终端会话已退出')
    if (source === 'user' && !session.userWritable) throw new Error('只读终端页签不接受输入')
    try {
      session.proc.write(data)
    } catch {
      // 进程在写入瞬间退出，忽略
    }
  },

  /** 读回放缓冲尾部（原始流，含 ANSI；给模型的展示由调用方归一化）。 */
  readTail(id: string, tailChars = 4000): string {
    const session = sessions.get(id)
    if (!session) throw new Error('终端会话不存在或已退出')
    const buffer = session.buffer
    return tailChars > 0 && buffer.length > tailChars ? buffer.slice(-tailChars) : buffer
  },

  bufferLength(id: string): number {
    return sessions.get(id)?.buffer.length ?? 0
  },

  resize(id: string, cols: number, rows: number): void {
    const session = sessions.get(id)
    if (!session || !session.alive) return
    if (cols === session.cols && rows === session.rows) return
    session.cols = cols
    session.rows = rows
    try {
      session.proc.resize(cols, rows)
    } catch {
      // Windows ConPTY / 已退出的流在刚启动时可能 resize 失败，下一次再试
    }
  },

  /** 结束会话：通知 + 移出注册表 + 杀进程。幂等。 */
  kill(id: string): void {
    const session = sessions.get(id)
    if (!session) return
    const wasAlive = session.alive
    flush(session)
    sessions.delete(id)
    if (activeTerminalId === id) activeTerminalId = null
    if (wasAlive) {
      try {
        session.proc.kill()
      } catch {
        // 已退出 / 正在退出
      }
    }
    if (session.origin === 'user' && session.ownerId) notifyOwner(session.ownerId)
    else notifyAll()
  },

  get(id: string): RegistrySession | null {
    return sessions.get(id) ?? null
  },

  listAll(): TerminalSessionInfo[] {
    return Array.from(sessions.values()).map(infoOf).sort((a, b) => a.createdAt - b.createdAt)
  },

  /** 渲染层上报的「当前激活终端」：AI 工具默认操作它。 */
  getActiveTerminalId(): string | null {
    return activeTerminalId && sessions.has(activeTerminalId) ? activeTerminalId : null
  },

  setActiveTerminalId(id: string | null): void {
    activeTerminalId = id && sessions.has(id) ? id : null
  },

  killAllForOwner(ownerId: number): void {
    for (const session of Array.from(sessions.values())) {
      if (session.origin === 'user' && session.ownerId === ownerId) terminalRegistry.kill(session.id)
    }
  },

  killAll(): void {
    for (const session of Array.from(sessions.values())) terminalRegistry.kill(session.id)
    activeTerminalId = null
  },

  /** 测试用 */
  countAll(): number {
    return sessions.size
  },

  /** 测试用：某个会话已有的回放缓冲 */
  replayForTest(id: string): string {
    return sessions.get(id)?.buffer ?? ''
  },

  titleFor
}
