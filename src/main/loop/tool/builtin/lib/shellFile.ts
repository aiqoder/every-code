import { createPaths, resolveWorkspacePathStrict } from './paths'
import { sftpGet, sftpList, sftpMkdir, sftpPut, type SftpLike } from './sftp'

/**
 * shell_file 的业务层：把 SFTP 原语接到「已保存的 SSH 服务器 / 已连接的会话」上，
 * 负责参数校验、本地路径约束与结果 JSON。
 *
 * 不 import electron；默认依赖在函数里惰性 require main/ssh/bridge（沿用 shell.ts
 * 的 loadPty 模式），测试可注入 deps 绕开。
 */

const OPERATION_TIMEOUT_MS = 120_000
const LIST_LIMIT = 1000

export interface ShellFileDeps {
  ensureSshSession(ref: string): Promise<{
    sessionId: string
    profile: { id?: string; name: string; host: string; username: string }
    reused: boolean
  }>
  sftpForSession(sessionId: string): Promise<SftpLike>
}

let depsModule: ShellFileDeps | null | undefined
let depsError = ''
let depsTest: ShellFileDeps | null = null

function loadDeps(): ShellFileDeps | null {
  if (depsTest) return depsTest
  if (depsModule !== undefined) return depsModule
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    depsModule = require('../../../../ssh/bridge') as ShellFileDeps
  } catch (err) {
    depsModule = null
    depsError = err instanceof Error ? err.message : String(err)
  }
  return depsModule
}

/** 测试用：注入 SSH 桥替身。 */
export function setShellFileDepsForTest(deps: ShellFileDeps | null): void {
  depsTest = deps
  if (deps) depsModule = undefined
}

const ACTIONS = ['upload', 'download', 'list', 'mkdir'] as const
type ShellFileAction = (typeof ACTIONS)[number]

function normalizeAction(value: unknown): ShellFileAction {
  const action = String(value ?? '')
    .trim()
    .toLowerCase()
  if ((ACTIONS as readonly string[]).includes(action)) return action as ShellFileAction
  throw new Error(`action 无效：${action || '（空）'}。可用：${ACTIONS.join(' / ')}`)
}

export async function runShellFile(
  raw: Record<string, unknown>,
  workspace: string,
  deps?: ShellFileDeps
): Promise<string> {
  const bridge = deps ?? loadDeps()
  if (!bridge) {
    throw new Error(`SSH 能力不可用${depsError ? `（${depsError.split('\n')[0]}）` : ''}`)
  }

  const action = normalizeAction(raw.action)
  const serverRef = typeof raw.server === 'string' ? raw.server.trim() : ''
  const sessionIdParam = typeof raw.session_id === 'string' ? raw.session_id.trim() : ''
  if (serverRef && sessionIdParam) {
    throw new Error(
      'server 与 session_id 只能二选一：连服务器用 server，操作已连接会话用 session_id'
    )
  }
  if (!serverRef && !sessionIdParam) {
    throw new Error('需要 server（SSH 服务器 name 或 id）或 session_id（已连接的 SSH 会话）之一')
  }

  // 解析目标会话：给 session_id 直接用；给 server 先连接（或复用）。
  let sessionId = sessionIdParam
  let serverLabel: string | undefined
  if (serverRef) {
    const connected = await bridge.ensureSshSession(serverRef)
    sessionId = connected.sessionId
    serverLabel = `${connected.profile.username}@${connected.profile.host}`
  }

  const sftp = await bridge.sftpForSession(sessionId)
  const started = Date.now()
  const paths = createPaths(workspace)

  const body: Record<string, unknown> = {
    action,
    session_id: sessionId,
    ok: true
  }
  if (serverLabel) body.server = serverLabel

  if (action === 'upload') {
    const localAbs = resolveWorkspacePathStrict(workspace, raw.local_path)
    const remote = requireRemote(raw.remote_path, 'upload')
    const result = await sftpPut(sftp, localAbs, remote, OPERATION_TIMEOUT_MS)
    body.local_path = paths.workspaceRelative(localAbs)
    body.remote_path = remote
    body.bytes = result.bytes
    body.elapsed_ms = result.ms
    return JSON.stringify(body)
  }

  if (action === 'download') {
    const remote = requireRemote(raw.remote_path, 'download')
    const localAbs = resolveWorkspacePathStrict(workspace, raw.local_path)
    const result = await sftpGet(sftp, remote, localAbs, OPERATION_TIMEOUT_MS)
    body.remote_path = remote
    body.local_path = paths.workspaceRelative(localAbs)
    body.bytes = result.bytes
    body.elapsed_ms = result.ms
    return JSON.stringify(body)
  }

  if (action === 'list') {
    const remote = requireRemote(raw.remote_path, 'list')
    const limit = clampLimit(raw.limit)
    const result = await sftpList(sftp, remote, limit, OPERATION_TIMEOUT_MS)
    body.remote_path = remote
    body.entries = result.entries
    body.total = result.total
    body.truncated = result.truncated
    body.elapsed_ms = Date.now() - started
    return JSON.stringify(body)
  }

  // mkdir
  const remote = requireRemote(raw.remote_path, 'mkdir')
  const recursive = raw.recursive === true || raw.recursive === 'true'
  const result = await sftpMkdir(sftp, remote, recursive, OPERATION_TIMEOUT_MS)
  body.remote_path = remote
  body.created = result.created
  body.elapsed_ms = Date.now() - started
  return JSON.stringify(body)
}

function requireRemote(value: unknown, action: string): string {
  const remote = String(value ?? '').trim()
  if (!remote) throw new Error(`${action} 需要 remote_path`)
  return remote
}

function clampLimit(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return LIST_LIMIT
  return Math.min(Math.floor(n), 5000)
}
