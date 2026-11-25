import type { CapabilityLibrary, ConnectorCatalog } from '../../../shared/capability'
import { syncMcpServers } from '../mcp/manager'
import { listLibrary } from './library'
import { collectConnectorConfigs } from './runtime'

/**
 * 连接本机全部连接器（能力中心原件 + 各智能体目录里的副本），返回带连接状态的库。
 * 没变化的连接直接复用，所以每次进页面、每次发起对话前调一次也不贵。
 */
export async function syncLocalConnectors(force = false): Promise<CapabilityLibrary> {
  const results = await syncMcpServers(collectConnectorConfigs(), force)
  const catalogs: Record<string, ConnectorCatalog> = {}
  for (const result of results) {
    catalogs[result.slug] = {
      slug: result.slug,
      status: result.error ? 'error' : 'connected',
      error: result.error || '',
      tools: result.error ? [] : result.tools
    }
  }
  lastCatalogs = catalogs
  return { ...listLibrary(), catalogs }
}

/** 最近一次同步拿到的工具目录。没同步过时为空，此时解析出的智能体没有连接器工具。 */
export function currentCatalogs(): Record<string, ConnectorCatalog> {
  return lastCatalogs
}

let lastCatalogs: Record<string, ConnectorCatalog> = {}
