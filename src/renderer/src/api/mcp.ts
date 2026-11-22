import request from '@/utils/request'
import { ensureClientId } from '@/lib/clientId'

/**
 * 用户注册的 MCP Server。契约与服务端 internal/logic/mcp/mcp_logic.go 一致：
 * 定义存服务端，连接与执行都在本机客户端；工具目录由本机 tools/list 回传。
 */

/** stdio / http（Streamable HTTP）/ sse（旧版 HTTP+SSE 双端点）。 */
export type McpTransport = 'stdio' | 'http' | 'sse'

export interface McpServer {
  id: number
  clientId: string
  name: string
  slug: string
  description: string
  transport: McpTransport | string
  command: string
  args: string[]
  env: Record<string, string>
  url: string
  headers: Record<string, string>
  enabled: boolean
  status: 'unknown' | 'connected' | 'error' | string
  lastError: string
  lastSyncedAt: string
  toolCount: number
}

export interface McpTool {
  id: number
  serverId: number
  name: string
  modelName: string
  description: string
  inputSchema: unknown
  enabled: boolean
}

export interface McpServerBody {
  name: string
  description?: string
  transport: McpTransport
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
}

export interface McpCatalogTool {
  name: string
  description: string
  inputSchema: unknown
}

export interface McpBinding {
  serverId: number
  toolNames: string[]
}

export async function listMcpServers(): Promise<McpServer[]> {
  const data = (await request.get('/mcp/servers', {
    params: { clientId: ensureClientId() }
  })) as { list?: unknown } | null
  return Array.isArray(data?.list) ? data.list.map(normalizeServer) : []
}

export async function createMcpServer(body: McpServerBody): Promise<McpServer> {
  return normalizeServer(
    await request.post('/mcp/servers', { ...body, clientId: ensureClientId() })
  )
}

export async function updateMcpServer(id: number, body: McpServerBody): Promise<McpServer> {
  return normalizeServer(
    await request.put(`/mcp/servers/${id}`, { ...body, clientId: ensureClientId() })
  )
}

export function deleteMcpServer(id: number): Promise<unknown> {
  return request.delete(`/mcp/servers/${id}`)
}

export async function listMcpTools(serverId: number): Promise<McpTool[]> {
  const data = (await request.get(`/mcp/servers/${serverId}/tools`)) as { list?: unknown } | null
  return Array.isArray(data?.list) ? data.list.map(normalizeTool) : []
}

/** 本机连接结果回传：tools 非空即覆盖目录；error 非空只记状态。 */
export function reportMcpCatalog(
  serverId: number,
  body: { tools?: McpCatalogTool[]; error?: string }
): Promise<unknown> {
  return request.post(`/mcp/servers/${serverId}/catalog`, body)
}

export function setMcpToolEnabled(toolId: number, enabled: boolean): Promise<unknown> {
  return request.patch(`/mcp/tools/${toolId}`, { enabled })
}

export async function listMcpBindings(agentDbId: number): Promise<McpBinding[]> {
  const data = (await request.get('/mcp/bindings', { params: { agentId: agentDbId } })) as {
    list?: unknown
  } | null
  if (!Array.isArray(data?.list)) return []
  return data.list.map((item) => {
    const row = (item ?? {}) as Record<string, unknown>
    return {
      serverId: typeof row.serverId === 'number' ? row.serverId : 0,
      toolNames: Array.isArray(row.toolNames) ? row.toolNames.map(String) : []
    }
  })
}

/** 全量覆盖某智能体对某 Server 的绑定；toolNames=[''] 表示整个 Server。 */
export function saveMcpBindings(
  agentDbId: number,
  serverId: number,
  toolNames: string[]
): Promise<unknown> {
  return request.put('/mcp/bindings', { agentId: agentDbId, serverId, toolNames })
}

function normalizeServer(raw: unknown): McpServer {
  const data = (raw ?? {}) as Record<string, unknown>
  return {
    id: typeof data.id === 'number' ? data.id : 0,
    clientId: typeof data.clientId === 'string' ? data.clientId : '',
    name: typeof data.name === 'string' ? data.name : '',
    slug: typeof data.slug === 'string' ? data.slug : '',
    description: typeof data.description === 'string' ? data.description : '',
    transport: typeof data.transport === 'string' ? data.transport : 'stdio',
    command: typeof data.command === 'string' ? data.command : '',
    args: Array.isArray(data.args) ? data.args.map(String) : [],
    env: stringMap(data.env),
    url: typeof data.url === 'string' ? data.url : '',
    headers: stringMap(data.headers),
    enabled: data.enabled === true,
    status: typeof data.status === 'string' ? data.status : 'unknown',
    lastError: typeof data.lastError === 'string' ? data.lastError : '',
    lastSyncedAt: typeof data.lastSyncedAt === 'string' ? data.lastSyncedAt : '',
    toolCount: typeof data.toolCount === 'number' ? data.toolCount : 0
  }
}

function normalizeTool(raw: unknown): McpTool {
  const data = (raw ?? {}) as Record<string, unknown>
  return {
    id: typeof data.id === 'number' ? data.id : 0,
    serverId: typeof data.serverId === 'number' ? data.serverId : 0,
    name: typeof data.name === 'string' ? data.name : '',
    modelName: typeof data.modelName === 'string' ? data.modelName : '',
    description: typeof data.description === 'string' ? data.description : '',
    inputSchema: data.inputSchema ?? null,
    enabled: data.enabled !== false
  }
}

function stringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    out[key] = value == null ? '' : String(value)
  }
  return out
}
