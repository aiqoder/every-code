/**
 * 本机客户端标识。所有「按客户端隔离」的请求（工具库 clientId、MCP Server 归属、
 * WS 上线）都用它。
 *
 * 权威副本在磁盘（<数据根>/client-id），主进程 ensureClientId() 负责生成与读取；
 * 这样包脚本也能拿到同一个值（注入为 EVERY_CLIENT_ID），不会各自编一个。
 * 这里保留 localStorage 缓存 + 同步读取，供同步取值的调用点使用。
 *
 * 迁移：磁盘上还没有值时，沿用升级前 localStorage 里的那个 id，避免服务端把它
 * 当成一台新设备。
 */
const clientKey = 'everycode.clientId'

let cached = ''

export function ensureClientId(): string {
  if (cached) return cached
  cached = localStorage.getItem(clientKey) || ''
  return cached
}

/** 启动时调用一次：以磁盘为准同步到内存与 localStorage。 */
export async function hydrateClientId(): Promise<string> {
  const fallback = localStorage.getItem(clientKey) || ''
  const bridge = window.api?.session
  if (!bridge?.clientId) {
    cached = fallback
    return cached
  }
  try {
    cached = await bridge.clientId(fallback)
  } catch {
    cached = fallback
  }
  if (cached) localStorage.setItem(clientKey, cached)
  return cached
}
