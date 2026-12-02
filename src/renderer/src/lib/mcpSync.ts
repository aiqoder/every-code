import type { ConnectorCatalog } from '@shared/local'

/**
 * 本机连接器同步：扫描 <数据根>/mcp，交给主进程连接并 tools/list。
 * 配置只存在用户电脑上；WS 上线时自动跑一次（复用已有连接），页面「重新连接」走 force。
 */

let syncing: Promise<ConnectorCatalog[] | null> | null = null

export async function syncMcpAll(force = false): Promise<ConnectorCatalog[] | null> {
  const api = window.api?.local
  if (!api?.syncMcp) return null
  if (syncing && !force) return syncing
  syncing = api.syncMcp(force).catch(() => null).finally(() => {
    syncing = null
  })
  return syncing
}
