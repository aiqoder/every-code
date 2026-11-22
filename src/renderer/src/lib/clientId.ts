/**
 * 本机客户端标识。localStorage 持久化，登录后所有「按客户端隔离」的
 * 请求（工具库 clientId、MCP Server 归属）都用它，与 WS 上线的 clientId 一致。
 */
const clientKey = 'everycode.clientId'

export function ensureClientId(): string {
  let id = localStorage.getItem(clientKey)
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem(clientKey, id)
  }
  return id
}
