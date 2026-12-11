import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app, safeStorage } from 'electron'
import type { SshProfile } from '../../shared/ssh'

/**
 * SSH 配置存储层：只依赖 electron 的 app / safeStorage，不碰 IPC、不碰终端注册表。
 *
 * 拆出来是为了让「工具直连 SSH」这条链路（main/loop 的 shell_exec / shell_file）
 * 能拿到配置与凭据，而不必引入 ipcMain / 渲染层。index.ts 的维护页、bridge.ts 的
 * 连接桥都复用这一份，凭据解密永远只在主进程内发生。
 *
 * 配置存 userData/ssh-profiles.json（与 schedules.json 同套路）；机密用
 * safeStorage 加密后以 base64 存同一文件，明文只在保存/测试时出现一次。
 */

export interface StoredProfile extends SshProfile {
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

export interface SshAuthLike {
  authType: 'password' | 'key'
  password?: string
  keyPath?: string
  keyPassphrase?: string
}

function storePath(): string {
  return join(app.getPath('userData'), 'ssh-profiles.json')
}

export function loadStore(): StoreFile {
  try {
    const raw = readFileSync(storePath(), 'utf8')
    const parsed = JSON.parse(raw) as StoreFile
    if (parsed && Array.isArray(parsed.profiles)) return { version: 1, profiles: parsed.profiles }
  } catch {
    // 首次使用 / 文件损坏：从空表开始
  }
  return { version: 1, profiles: [] }
}

export function saveStore(store: StoreFile): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(storePath(), JSON.stringify(store, null, 2), 'utf8')
}

export function encryptSecret(value: string): { text: string; encrypted: boolean } {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { text: safeStorage.encryptString(value).toString('base64'), encrypted: true }
    }
  } catch {
    // 密钥环不可用：退回明文（hasSecret 语义不变，仅落盘方式降级）
  }
  return { text: Buffer.from(value, 'utf8').toString('base64'), encrypted: false }
}

export function decryptSecret(
  secret: { text: string; encrypted: boolean } | undefined
): string | undefined {
  if (!secret?.text) return undefined
  if (!secret.encrypted) return Buffer.from(secret.text, 'base64').toString('utf8')
  try {
    return safeStorage.decryptString(Buffer.from(secret.text, 'base64'))
  } catch {
    return undefined
  }
}

export function toPublic(profile: StoredProfile): SshProfile {
  const { secrets, ...rest } = profile
  void secrets
  return rest
}

export function findProfile(profileId: string): StoredProfile | null {
  return loadStore().profiles.find((item) => item.id === profileId) ?? null
}

/**
 * 按 id 或名称解析配置，给「模型只知道服务器名」的调用路径用。
 *
 * 先按 id 精确匹配，再按名称精确，最后按名称大小写不敏感。命中多个（重名）
 * 直接报错并列出 id，不能静默取第一个——否则模型会连到错误的服务器。
 */
export function findProfileByRef(ref: string): StoredProfile | null {
  const key = String(ref ?? '').trim()
  if (!key) return null
  const profiles = loadStore().profiles
  const byId = profiles.find((item) => item.id === key)
  if (byId) return byId
  const exact = profiles.filter((item) => item.name === key)
  const matches =
    exact.length > 0
      ? exact
      : profiles.filter((item) => item.name.toLowerCase() === key.toLowerCase())
  if (matches.length === 0) return null
  if (matches.length > 1) {
    const ids = matches.map((item) => `${item.name}（${item.id}）`).join('、')
    throw new Error(`有多个名称匹配「${key}」的 SSH 服务器：${ids}。请改用 id 指定`)
  }
  return matches[0]
}

export function authOf(profile: StoredProfile): SshAuthLike {
  return {
    authType: profile.authType,
    password: decryptSecret(
      profile.secrets?.password
        ? { text: profile.secrets.password, encrypted: profile.secrets.encrypted }
        : undefined
    ),
    keyPath: profile.keyPath,
    keyPassphrase: decryptSecret(
      profile.secrets?.keyPassphrase
        ? { text: profile.secrets.keyPassphrase, encrypted: profile.secrets.encrypted }
        : undefined
    )
  }
}

export function listProfiles(): SshProfile[] {
  return loadStore().profiles.map(toPublic)
}

/** 连接成功后集中回写指纹与最近连接时间（TOFU），避免多处重复 load/save。 */
export function touchProfile(
  profileId: string,
  patch: { fingerprint?: string; connectedAt?: number }
): void {
  const store = loadStore()
  const target = store.profiles.find((item) => item.id === profileId)
  if (!target) return
  if (patch.fingerprint && patch.fingerprint !== target.hostFingerprint) {
    target.hostFingerprint = patch.fingerprint
  }
  if (patch.connectedAt) target.lastConnectedAt = patch.connectedAt
  saveStore(store)
}
