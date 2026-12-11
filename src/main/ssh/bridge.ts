import type { Client, SFTPWrapper } from 'ssh2'
import type { PtyLike } from '../terminal/session'
import { terminalRegistry } from '../terminal/session'
import { sshConnect, type SshConnection } from './sshPty'
import {
  authOf,
  findProfile,
  findProfileByRef,
  listProfiles,
  touchProfile,
  type StoredProfile
} from './store'

/**
 * SSH 连接桥：把「已保存的 profile」连成统一终端注册表里的 origin='ssh' 会话，
 * 并让 AI 工具（shell_exec 的 server 参数、shell_file 的 SFTP）复用同一条连接。
 *
 * 与 IPC 无关，也不依赖渲染层；只被 main/terminal（用户手动开页签）、
 * main/ssh/index（维护页 re-export）和 main/loop 的工具（惰性 require）使用。
 *
 * 一个 profile 同时只保留一条活会话（liveByProfile）；用户手动开的页签和
 * AI 工具连接的是同一条，所以 AI 能在用户看得见的终端里执行命令。
 */

interface LiveSshHandles {
  client: Client
  profileId: string
  /** 懒开的 SFTP 通道；并发请求共享同一个 pending，避免开多条 channel */
  sftp: SFTPWrapper | null
  sftpPending: Promise<SFTPWrapper> | null
}

const liveByProfile = new Map<string, string>()
const liveById = new Map<string, LiveSshHandles>()

export interface SshConnectedProfile {
  id: string
  name: string
  host: string
  username: string
}

function remoteOf(profile: { username: string; host: string }): string {
  return `${profile.username}@${profile.host}`
}

/** 注销一条会话的连接映射（幂等）：onExit / 显式 kill 都会走到这里。 */
function unregister(sessionId: string): void {
  const handles = liveById.get(sessionId)
  if (handles) {
    liveById.delete(sessionId)
    if (liveByProfile.get(handles.profileId) === sessionId) {
      liveByProfile.delete(handles.profileId)
    }
    try {
      handles.sftp?.end()
    } catch {
      // 通道可能已随连接一起关闭
    }
    handles.sftp = null
    handles.sftpPending = null
  }
}

/**
 * 按 profile 建立 SSH 会话，包装成 PtyLike 交给终端注册表。
 *
 * 签名保持与旧实现一致（terminal/index.ts 直接调用），并在成功连接后登记
 * sessionId ↔ client，供 shell_file 复用 SFTP。
 */
export async function connectSshProfile(
  profileId: string,
  cols: number,
  rows: number,
  forward: {
    onData: (sessionId: string, chunk: string) => void
    onExit: (sessionId: string, exitCode: number) => void
  }
): Promise<{
  sessionId: string
  proc: PtyLike
  profile: SshConnectedProfile
  start(): void
}> {
  const stored: StoredProfile | null = findProfile(profileId)
  if (!stored) throw new Error('SSH 服务器不存在，可能已被删除')

  const connection: SshConnection = await sshConnect({
    profile: {
      id: stored.id,
      name: stored.name,
      host: stored.host,
      port: stored.port ?? 22,
      username: stored.username
    },
    auth: authOf(stored),
    cols,
    rows,
    expectedFingerprint: stored.hostFingerprint
  })

  // 首次连接（TOFU）：把指纹写回 profile；匹配失败会在 sshConnect 内抛错。
  // lastConnectedAt 每次都更新。
  touchProfile(stored.id, {
    fingerprint: connection.fingerprint,
    connectedAt: Date.now()
  })

  liveById.set(connection.sessionId, {
    client: connection.client,
    profileId: stored.id,
    sftp: null,
    sftpPending: null
  })

  return {
    sessionId: connection.sessionId,
    proc: connection.proc,
    profile: {
      id: stored.id,
      name: stored.name,
      host: stored.host,
      username: stored.username
    },
    start(): void {
      connection.start({
        onData: (id, chunk) => forward.onData(id, chunk),
        onExit: (id, code) => {
          unregister(id)
          forward.onExit(id, code)
        }
      })
    }
  }
}

export interface EnsureSshSessionResult {
  sessionId: string
  profile: SshConnectedProfile
  reused: boolean
}

/**
 * 按 id 或名称连接（或复用）SSH 会话，注册成 origin='ssh' 的终端会话。
 * 不执行任何命令——只把终端打开，后续用 shell_exec({ session_id }) 操作。
 *
 * 复用判定：该 profile 已有活会话，且注册表里仍是 alive 的 ssh 会话。
 * 用户手动开的页签也走 connectSshProfile 登记映射，所以能直接被这里复用。
 */
export async function ensureSshSession(
  ref: string,
  cols?: number,
  rows?: number
): Promise<EnsureSshSessionResult> {
  const stored = findProfileByRef(ref)
  if (!stored) throw new Error(`没有找到名为或 id 为「${ref}」的 SSH 服务器`)

  const existingId = liveByProfile.get(stored.id)
  if (existingId) {
    const record = terminalRegistry.get(existingId)
    if (record && record.alive && record.origin === 'ssh') {
      return {
        sessionId: existingId,
        profile: { id: stored.id, name: stored.name, host: stored.host, username: stored.username },
        reused: true
      }
    }
    // 映射还在但会话已死：清掉再重建
    unregister(existingId)
  }

  const remote = remoteOf(stored)
  const connection = await connectSshProfile(stored.id, cols ?? 120, rows ?? 30, {
    onData: (id, chunk) => terminalRegistry.ingest(id, chunk),
    onExit: (id, code) => {
      terminalRegistry.markExit(id, code)
      // 工具建的会话没有 owner，退出后注册表 markExit 已删除记录，映射由桥上注销
    }
  })

  terminalRegistry.create({
    id: connection.sessionId,
    origin: 'ssh',
    title: connection.profile.name,
    cwd: remote,
    shell: 'SSH',
    remote,
    cols: cols ?? 120,
    rows: rows ?? 30,
    proc: connection.proc
  })
  connection.start()
  liveByProfile.set(stored.id, connection.sessionId)

  return { sessionId: connection.sessionId, profile: connection.profile, reused: false }
}

/** 拿到某条活会话的 SFTP 通道（与 shell 共用一条 ssh2 连接）。 */
export async function sftpForSession(sessionId: string): Promise<SFTPWrapper> {
  const record = terminalRegistry.get(sessionId)
  if (!record || !record.alive || record.origin !== 'ssh') {
    throw new Error('SSH 会话不存在或已断开，请先用 server 重新连接')
  }
  const handles = liveById.get(sessionId)
  if (!handles) {
    throw new Error('该 SSH 会话的连接信息已失效，请重新连接后再试')
  }
  if (handles.sftp) return handles.sftp
  if (handles.sftpPending) return handles.sftpPending
  handles.sftpPending = new Promise<SFTPWrapper>((resolve, reject) => {
    handles.client.sftp((err, sftp) => {
      if (err) {
        handles.sftpPending = null
        reject(new Error(err instanceof Error ? err.message : String(err)))
      } else {
        handles.sftp = sftp
        handles.sftpPending = null
        resolve(sftp)
      }
    })
  })
  return handles.sftpPending
}

export interface SshServerInfo {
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

/** shell_session_list 的 servers 段：已保存的服务器 + 是否已有活会话。 */
export function listSshServers(): SshServerInfo[] {
  return listProfiles().map((profile) => {
    const existingId = liveByProfile.get(profile.id)
    const record = existingId ? terminalRegistry.get(existingId) : null
    const alive = Boolean(existingId && record && record.alive && record.origin === 'ssh')
    return {
      id: profile.id,
      name: profile.name,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      hasSecret: profile.hasSecret,
      lastConnectedAt: profile.lastConnectedAt,
      session_id: alive ? existingId : undefined,
      session_alive: alive
    }
  })
}

/** 测试/退出清理：断开全部由桥建立的连接。 */
export function closeAllSshSessions(): void {
  for (const sessionId of Array.from(liveById.keys())) {
    const record = terminalRegistry.get(sessionId)
    try {
      record?.proc.kill()
    } catch {
      // 已断开
    }
    unregister(sessionId)
  }
}
