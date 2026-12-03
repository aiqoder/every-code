/**
 * 本机条目 → 服务端库请求体的映射。
 *
 * 服务端不区分来源，条目按 (user, client, name) 归属；协议固定 websocket，
 * 真正执行发生在客户端。纯函数，方便脱离 Electron 做回归测试。
 */
import type { ConnectorCatalog, LocalMcpItem, LocalSkillItem, LocalToolItem } from './local'

export interface ParamSyncInput {
  name: string
  paramType: string
  description: string
  isRequired: boolean
}

export interface ToolSyncInput {
  name: string
  description: string
  protocol: 'websocket'
  /** 本机工具脚本的绝对路径；服务端执行时原样下发，客户端据此定位文件。 */
  folder: string
  parameters: ParamSyncInput[]
  clientId: string
}

export interface SkillSyncInput {
  name: string
  description: string
  protocol: 'websocket'
  folder: string
  clientId: string
}

export interface McpServerSyncInput {
  clientId: string
  slug: string
  name: string
  description: string
  transport: 'stdio' | 'http' | 'sse'
  command: string
  args: string[]
  env: Record<string, string>
  url: string
  headers: Record<string, string>
  enabled: boolean
}

export interface McpServerSyncPlan {
  slug: string
  input: McpServerSyncInput
  /** 本机最近一次连接结果；没有成功连接时不上报，避免清空服务端已有目录。 */
  catalog: { tools: { name: string; description: string; inputSchema: unknown }[]; error: string } | null
}

/** 一个本地工具 → 服务端库请求体。 */
export function toolSyncInput(item: LocalToolItem, clientId: string): ToolSyncInput {
  return {
    name: item.name,
    description: item.description,
    protocol: 'websocket',
    clientId,
    folder: item.path,
    parameters: (item.parameters || []).map((param) => ({
      name: param.name,
      paramType: param.type,
      description: param.description,
      isRequired: param.required
    }))
  }
}

/** 只映射可用的工具文件；同名工具只保留先出现的一个。 */
export function toolSyncInputs(items: readonly LocalToolItem[], clientId: string): ToolSyncInput[] {
  const seen = new Set<string>()
  const out: ToolSyncInput[] = []
  for (const item of items) {
    const name = (item.name || '').trim()
    if (!name || item.error || seen.has(name)) continue
    seen.add(name)
    out.push(toolSyncInput(item, clientId))
  }
  return out
}

/** 一个本地技能 → 服务端库请求体。folder 是客户端上的绝对路径。 */
export function skillSyncInput(item: LocalSkillItem, clientId: string): SkillSyncInput {
  return {
    name: item.name,
    description: item.description,
    protocol: 'websocket',
    folder: item.path,
    clientId
  }
}

/** 只映射可用技能；同名技能只保留先出现的一个，避免服务端重复条目。 */
export function skillSyncInputs(items: readonly LocalSkillItem[], clientId: string): SkillSyncInput[] {
  const seen = new Set<string>()
  const out: SkillSyncInput[] = []
  for (const item of items) {
    const name = (item.name || '').trim()
    const folder = (item.path || '').trim()
    if (!name || !folder || item.error || seen.has(name)) continue
    seen.add(name)
    out.push({ ...skillSyncInput(item, clientId), name, folder })
  }
  return out
}

/** 一个本地 MCP 配置 → 服务端 Server 请求体 + 目录回传计划。 */
export function mcpServerSyncPlan(
  item: LocalMcpItem,
  catalog: ConnectorCatalog | undefined,
  clientId: string
): McpServerSyncPlan | null {
  const config = item.config
  if (!config || item.error) return null
  const transport: McpServerSyncInput['transport'] =
    config.transport === 'http' || config.transport === 'sse' ? config.transport : 'stdio'
  return {
    slug: item.slug,
    input: {
      clientId,
      slug: item.slug,
      name: config.name.trim() || item.slug,
      description: config.description,
      transport,
      command: config.command,
      args: [...config.args],
      env: { ...config.env },
      url: config.url,
      headers: { ...config.headers },
      enabled: config.enabled
    },
    catalog:
      catalog && catalog.status === 'connected'
        ? {
            tools: catalog.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema
            })),
            error: catalog.error
          }
        : null
  }
}

export function mcpServerSyncPlans(
  items: readonly LocalMcpItem[],
  catalogs: Record<string, ConnectorCatalog>,
  clientId: string
): McpServerSyncPlan[] {
  const plans: McpServerSyncPlan[] = []
  for (const item of items) {
    const plan = mcpServerSyncPlan(item, catalogs[item.slug], clientId)
    if (plan) plans.push(plan)
  }
  return plans
}
