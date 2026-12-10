import { app, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { safeStorage } from 'electron'
import { sshConnect, type SshConnection } from './sshPty'
import type { PtyLike } from '../terminal/session'
import { SshChannel, type SshProfile, type SshSaveRequest, type SshTestResult } from '../../shared/ssh'

/**
 * SSH 维护的主进程侧：配置存取、机密加密、连接测试、建立远程会话。
 *
 * 配置存 userData/ssh-profiles.json（与 schedules.json 同套路）；机密用
 * safeStorage 加密后以 base64 存同一文件，明文只在 save/test 请求里出现一次，
 * 列表接口永远只回 SshProfile。连接走 sshPty 的适配层，包装成 PtyLike 交给
 * 终端注册表——SSH 会话与本地 shell 会话共用页签、回放和 AI 工具。
 */

interface StoredProfile extends SshProfile {
  secrets?: {
    encrypted: boolean
    password?: string
    keyPassphrase?: string
  }
}

interface StoreFile {
  version: 1
  profiles: StoredProfile[]
}

let registered = false

function storePath(): string {
  return join(app.getPath('userData'), 'ssh-profiles.json')
}

function loadStore(): StoreFile {
  try {
    const raw = readFileSync(storePath(), 'utf8')
    const parsed = JSON.parse(raw) as StoreFile
    if (parsed && Array.isArray(parsed.profiles)) return { version: 1, profiles: parsed.profiles }
  } catch {
    // 首次使用 / 文件损坏：从空表开始
  }
  return { version: 1, profiles: [] }
}

function saveStore(store: StoreFile): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(storePath(), JSON.stringify(store, null, 2), 'utf8')
}

function encryptSecret(value: string): { text: string; encrypted: boolean } {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { text: safeStorage.encryptString(value).toString('base64'), encrypted: true }
    }
  } catch {
    // 密钥环不可用：退回明文（hasSecret 语义不变，仅落盘方式降级）
  }
  return { text: Buffer.from(value, 'utf8').toString('base64'), encrypted: false }
}

function decryptSecret(secret: { text: string; encrypted: boolean } | undefined): string | undefined {
  if (!secret?.text) return undefined
  if (!secret.encrypted) return Buffer.from(secret.text, 'base64').toString('utf8')
  try {
    return safeStorage.decryptString(Buffer.from(secret.text, 'base64'))
  } catch {
    return undefined
  }
}

function toPublic(profile: StoredProfile): SshProfile {
  const { secrets, ...rest } = profile
  void secrets
  return rest
}

function findProfile(profileId: string): StoredProfile | null {
  return loadStore().profiles.find((item) => item.id === profileId) ?? null
}

function authOf(profile: StoredProfile): {
  authType: 'password' | 'key'
  password?: string
  keyPath?: string
  keyPassphrase?: string
} {
  return {
    authType: profile.authType,
    password: decryptSecret(profile.secrets?.password ? { text: profile.secrets.password, encrypted: profile.secrets.encrypted } : undefined),
    keyPath: profile.keyPath,
    keyPassphrase: decryptSecret(
      profile.secrets?.keyPassphrase
        ? { text: profile.secrets.keyPassphrase, encrypted: profile.secrets.encrypted }
        : undefined
    )
  }
}

function normalizeSaveRequest(raw: unknown): SshSaveRequest {
  if (typeof raw !== 'object' || raw === null) throw new Error('SSH 配置参数无效')
  const req = raw as Record<string, unknown>
  const name = String(req.name ?? '').trim()
  const host = String(req.host ?? '').trim()
  const username = String(req.username ?? '').trim()
  if (!name) throw new Error('名称不能为空')
  if (!host) throw new Error('主机地址不能为空')
  if (!username) throw new Error('用户名不能为空')
  const authType = req.authType === 'key' ? 'key' : 'password'
  const port = Number(req.port ?? 22)
  return {
    id: typeof req.id === 'string' ? req.id : undefined,
    name,
    host,
    port: Number.isFinite(port) && port > 0 ? Math.floor(port) : 22,
    username,
    authType,
    keyPath: authType === 'key' ? String(req.keyPath ?? '').trim() || undefined : undefined,
    password: typeof req.password === 'string' && req.password ? req.password : undefined,
    keyPassphrase:
      typeof req.keyPassphrase === 'string' && req.keyPassphrase ? req.keyPassphrase : undefined
  }
}

function saveProfile(raw: unknown): SshProfile[] {
  const req = normalizeSaveRequest(raw)
  const store = loadStore()
  const existing = req.id ? store.profiles.find((item) => item.id === req.id) : undefined

  const profile: StoredProfile =
    existing ??
    ({
      id: randomUUID(),
      createdAt: Date.now(),
      hasSecret: false
    } as StoredProfile)

  profile.name = req.name
  profile.host = req.host
  profile.port = req.port ?? 22
  profile.username = req.username
  profile.authType = req.authType
  profile.keyPath = req.keyPath

  // 机密只在传入时落盘；不传保留旧值（编辑时不强迫重输密码）
  profile.secrets = profile.secrets ?? { encrypted: true }
  if (req.authType === 'password' && req.password) {
    const enc = encryptSecret(req.password)
    profile.secrets = { encrypted: enc.encrypted, password: enc.text }
  }
  if (req.keyPassphrase) {
    const enc = encryptSecret(req.keyPassphrase)
    profile.secrets = {
      ...profile.secrets,
      encrypted: enc.encrypted && (profile.secrets?.encrypted ?? true),
      keyPassphrase: enc.text
    }
  }
  const secretValue = req.authType === 'password' ? profile.secrets.password : profile.keyPath
  profile.hasSecret = Boolean(secretValue)

  if (!existing) store.profiles.push(profile)
  saveStore(store)
  return store.profiles.map(toPublic)
}

function deleteProfile(profileId: unknown): SshProfile[] {
  if (typeof profileId !== 'string' || !profileId) throw new Error('SSH 配置 id 无效')
  const store = loadStore()
  store.profiles = store.profiles.filter((item) => item.id !== profileId)
  saveStore(store)
  return store.profiles.map(toPublic)
}

function listProfiles(): SshProfile[] {
  return loadStore().profiles.map(toPublic)
}

/** 连接测试：拿到 ready 即认为成功，随即断开。 */
async function testProfile(raw: unknown): Promise<SshTestResult> {
  try {
    const req = normalizeSaveRequest(raw)
    // 编辑已有配置时不强迫重输密码：没传机密就用存储的那份
    const stored = req.id ? findProfile(req.id) : null
    const auth = stored
      ? authOf(stored)
      : {
          authType: req.authType,
          password: req.password,
          keyPath: req.keyPath,
          keyPassphrase: req.keyPassphrase
        }
    const connection = await sshConnect({
      profile: { name: req.name, host: req.host, port: req.port ?? 22, username: req.username },
      auth,
      cols: 80,
      rows: 24,
      expectedFingerprint: stored?.hostFingerprint
    })
    connection.proc.kill()
    return {
      ok: true,
      banner: connection.banner,
      fingerprint: connection.fingerprint
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 建立 SSH 会话：返回包装好的 proc 与 profile，事件转发在 start() 之后开始。
 * TOFU：首次连接把指纹记下来（由这里的回写落盘），之后不匹配直接拒绝。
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
  profile: { id: string; name: string; host: string; username: string }
  start(): void
}> {
  const stored = findProfile(profileId)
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

  // 首次连接（TOFU）：把指纹写回 profile；匹配失败会在 sshConnect 内抛错
  if (connection.fingerprint && connection.fingerprint !== stored.hostFingerprint) {
    const store = loadStore()
    const target = store.profiles.find((item) => item.id === stored.id)
    if (target) {
      target.hostFingerprint = connection.fingerprint
      target.lastConnectedAt = Date.now()
      saveStore(store)
    }
  } else {
    const store = loadStore()
    const target = store.profiles.find((item) => item.id === stored.id)
    if (target) target.lastConnectedAt = Date.now()
    if (target) saveStore(store)
  }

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
        onExit: (id, code) => forward.onExit(id, code)
      })
    }
  }
}

export function registerSsh(): void {
  if (registered) return
  registered = true

  ipcMain.handle(SshChannel.list, () => listProfiles())
  ipcMain.handle(SshChannel.save, (_event, raw: unknown) => saveProfile(raw))
  ipcMain.handle(SshChannel.delete, (_event, rawId: unknown) => deleteProfile(rawId))
  ipcMain.handle(SshChannel.test, (_event, raw: unknown) => testProfile(raw))
}
