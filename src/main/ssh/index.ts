import { ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { sshConnect } from './sshPty'
import {
  SshChannel,
  type SshProfile,
  type SshSaveRequest,
  type SshTestResult
} from '../../shared/ssh'
import {
  authOf,
  encryptSecret,
  findProfile,
  listProfiles,
  loadStore,
  saveStore,
  toPublic,
  type StoredProfile
} from './store'

/**
 * SSH 维护的主进程侧：配置存取、机密加密、连接测试、建立远程会话。
 *
 * 配置存取与凭据解密在 ./store（工具直连 SSH 也复用那一份）；连接桥在 ./bridge
 * （把 profile 连成统一终端注册表里的 ssh 会话，并登记 SFTP 可复用的连接）。
 * 本文件只保留 IPC 维护接口与连接测试。
 *
 * 对外仍导出 connectSshProfile，保持 main/terminal 的引用不变。
 */

export { connectSshProfile } from './bridge'

let registered = false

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

export function registerSsh(): void {
  if (registered) return
  registered = true

  ipcMain.handle(SshChannel.list, () => listProfiles())
  ipcMain.handle(SshChannel.save, (_event, raw: unknown) => saveProfile(raw))
  ipcMain.handle(SshChannel.delete, (_event, rawId: unknown) => deleteProfile(rawId))
  ipcMain.handle(SshChannel.test, (_event, raw: unknown) => testProfile(raw))
}
