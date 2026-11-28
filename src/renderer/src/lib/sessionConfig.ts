const baseKey = 'everycode.apiBase'
const secretKey = 'everycode.apiKey'
const historyKey = 'everycode.apiBaseHistory'
const historyLimit = 8

/**
 * 登录态存储。
 *
 * 接口地址与密钥存到磁盘的 <数据根>/session.json（主进程 session.ts 负责），
 * 不再放 Chromium 的 localStorage —— 那份是 LevelDB 二进制，插件与脚本读不到，
 * 导致配套工具只能让用户重复填写接口地址和密钥。
 *
 * 但调用点（axios 拦截器、WS、截图等）都是同步取值的，所以这里维护一份内存副本：
 * 启动时 hydrateSession() 从主进程拉一次，之后的写操作同步更新内存并异步落盘。
 * 内存副本为空时才回落到旧的 localStorage（一次性迁移用，见 hydrateSession）。
 */

let cachedBase = ''
let cachedKey = ''
let hydrated = false

export function defaultApiBase(): string {
  return String(import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8182/api').replace(/\/$/, '')
}

/** 补上协议，并保证以 /api 结尾。 */
export function normalizeApiBase(input: string): string {
  let value = input.trim()
  if (!value) throw new Error('请填写接口地址')
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`
  value = value.replace(/\/+$/, '')
  if (!/\/api$/i.test(value)) value = `${value}/api`
  return value
}

export function readApiBase(): string {
  return cachedBase || defaultApiBase()
}

export function readApiKey(): string {
  return cachedKey
}

/**
 * 启动时调用一次：把磁盘上的登录态读进内存。
 *
 * 磁盘上还没有 session.json、而旧 localStorage 里有值时，把这唯一一份搬到磁盘，
 * 搬成功后清掉 localStorage 里的密钥，避免两份数据不一致。
 */
export async function hydrateSession(): Promise<void> {
  if (hydrated) return
  hydrated = true
  const bridge = window.api?.session
  if (!bridge) {
    // 浏览器预览等没有 preload 的环境：沿用旧行为。
    cachedBase = localStorage.getItem(baseKey) || ''
    cachedKey = localStorage.getItem(secretKey) || ''
    return
  }
  try {
    const disk = await bridge.read()
    cachedBase = disk.apiBase || ''
    cachedKey = disk.apiKey || ''
    if (disk.legacy) {
      const legacyBase = localStorage.getItem(baseKey) || ''
      const legacyKey = localStorage.getItem(secretKey) || ''
      if (legacyKey) {
        const saved = await bridge.write({
          apiBase: legacyBase ? normalizeApiBase(legacyBase) : defaultApiBase(),
          apiKey: legacyKey
        })
        cachedBase = saved.apiBase || ''
        cachedKey = saved.apiKey || ''
        localStorage.removeItem(secretKey)
        localStorage.removeItem(baseKey)
      }
    }
  } catch {
    // 读盘失败按未登录处理，用户重新登录即可写回去。
  }
}

function readStoredHistory(): string[] {
  try {
    const raw = localStorage.getItem(historyKey)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  } catch {
    return []
  }
}

/** 最近用过的接口地址，加上当前已保存的地址。 */
export function readApiBaseHistory(): string[] {
  const saved = readStoredHistory()
  const current = cachedBase
  if (current && !saved.includes(current)) return [current, ...saved].slice(0, historyLimit)
  return saved.slice(0, historyLimit)
}

export function rememberApiBase(base: string): void {
  const next = [base, ...readStoredHistory().filter((item) => item !== base)].slice(0, historyLimit)
  localStorage.setItem(historyKey, JSON.stringify(next))
}

/** 登录：写内存 + 落盘。落盘失败要抛出来，否则会出现「看着登录了其实没存住」。 */
export async function saveSession(base: string, apiKey: string): Promise<void> {
  cachedBase = base
  cachedKey = apiKey
  const bridge = window.api?.session
  if (!bridge) {
    localStorage.setItem(baseKey, base)
    localStorage.setItem(secretKey, apiKey)
    return
  }
  await bridge.write({ apiBase: base, apiKey })
}

/** 登出：只清密钥，保留接口地址。 */
export async function clearApiKey(): Promise<void> {
  const base = cachedBase
  cachedKey = ''
  const bridge = window.api?.session
  if (!bridge) {
    localStorage.removeItem(secretKey)
    return
  }
  try {
    await bridge.clear()
  } catch {
    // 清盘失败不影响本次登出，内存已经清掉了。
  }
  cachedBase = base || cachedBase
}
