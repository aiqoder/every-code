import { listMcpServers, reportMcpCatalog, type McpCatalogTool, type McpServer } from '@/api/mcp'
import type { McpServerConfig } from '../../../shared/loop'

/**
 * 本机 MCP 同步：拉服务端配置 → 主进程连接并 tools/list → 目录回传服务端。
 * WS 上线时自动跑一次（复用已有连接），MCP 页面上的「同步」按钮走 force。
 */

let syncing: Promise<void> | null = null

export async function syncMcpAll(force = false): Promise<void> {
  if (syncing) return syncing
  syncing = run(force).finally(() => {
    syncing = null
  })
  return syncing
}

async function run(force: boolean): Promise<void> {
  const api = window.api?.loop
  if (!api?.mcpSync) return
  let servers: McpServer[]
  try {
    servers = await listMcpServers()
  } catch {
    // 服务端不可达时不动本机连接，等下次上线重试。
    return
  }
  const configs: McpServerConfig[] = servers.map((server) => ({
    id: server.id,
    slug: server.slug,
    transport: server.transport === 'http' ? 'http' : server.transport === 'sse' ? 'sse' : 'stdio',
    command: server.command,
    args: server.args,
    env: server.env,
    url: server.url,
    headers: server.headers,
    enabled: server.enabled
  }))
  let results
  try {
    results = await api.mcpSync(configs, force)
  } catch {
    return
  }
  // 逐台回传；单台失败不影响其它 Server。
  await Promise.all(
    results.map(async (result) => {
      try {
        if (result.error) {
          await reportMcpCatalog(result.id, { error: result.error })
        } else {
          const tools: McpCatalogTool[] = result.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema
          }))
          await reportMcpCatalog(result.id, { tools })
        }
      } catch {
        // 回传失败下次同步会再报。
      }
    })
  )
}
