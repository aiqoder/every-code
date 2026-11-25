import { listAllLlmModels } from '@/api/llm'
import { isProviderEnabled } from '@/lib/providerEnabled'
import { DEFAULT_AGENT_LABEL, isLegacyBuiltinKey } from '@shared/builtinAgent'
import request from '@/utils/request'

export { DEFAULT_AGENT_LABEL }

/** 兜底名称：还没选中智能体时展示。 */
export function agentLabel(agents: AgentItem[], agentId: string): string {
  const id = agentId.trim()
  if (!id) return DEFAULT_AGENT_LABEL
  const hit = agents.find((item) => item.agentId === id)
  return hit?.name || DEFAULT_AGENT_LABEL
}

/** 服务端标记的默认智能体；没标记时取列表第一项（本机智能体没有「全局」概念）。 */
export function defaultAgentId(agents: AgentItem[]): string {
  const marked = agents.find((item) => item.isDefault && item.agentId)
  return marked?.agentId || agents.find((item) => item.agentId)?.agentId || ''
}

export interface AgentItem {
  id: number
  /** 用户填写的标识，只含字母，多段用中划线连接。聊天请求用这个，不用数字主键。 */
  agentId: string
  name: string
  description: string
  /** 头像 URL 或 data URI，服务端没有头像时为空。 */
  avatar?: string
  /** 未选择智能体时使用的默认项（管理员在后台设置）。 */
  isDefault?: boolean
  /** 管理员配置的全局智能体，普通用户只读。 */
  isGlobal?: boolean
}

export interface ModelItem {
  id: number
  name: string
  providerId?: number
  providerName?: string
  /** 是否支持图片 / 文件附件；不支持时前端要先拦住，别等服务端报错。 */
  attachment?: boolean
}

interface Page<T> {
  list?: T[]
}

/**
 * 聊天可选的智能体 = 本机已安装的智能体（包）。
 * 服务端不再下发全局智能体；提示词、工具、技能都从本机目录读，随请求带给服务端。
 */
export async function listAgents(): Promise<AgentItem[]> {
  const home = await window.api?.loop?.listAgentHome?.()
  const packages = Array.isArray(home?.packages) ? home.packages : []
  return packages.map((pkg, index) => ({
    id: index + 1,
    agentId: pkg.id,
    name: pkg.name || pkg.id,
    description: pkg.description || '',
    avatar: pkg.avatar || ''
  }))
}

/**
 * 服务端上的智能体（只剩给定时任务用的那部分）。普通用户看不到全局智能体，通常是空列表。
 */
export function listServerAgents(): Promise<AgentItem[]> {
  return request.get('/agents').then((data) => {
    const page = data as unknown as Page<Partial<AgentItem>> | Partial<AgentItem>[]
    const list = Array.isArray(page) ? page : page.list || []
    return list.flatMap((item) => {
      if (!item || typeof item.id !== 'number') return []
      return [
        {
          id: item.id,
          agentId: typeof item.agentId === 'string' ? item.agentId.trim() : '',
          name: item.name || '',
          description: item.description || '',
          avatar: typeof item.avatar === 'string' ? item.avatar.trim() : '',
          isDefault: item.isDefault === true,
          isGlobal: item.isGlobal === true
        }
      ]
    })
  })
}

/**
 * 本地记住的智能体仍可用就保留，否则退回服务端默认智能体。
 * 智能体全部由服务端配置，客户端不再有内置兜底标识。
 */
export function usableAgentId(stored: string, agents: AgentItem[]): string {
  const current = resolveAgentKey(stored, agents)
  if (current && agents.some((item) => item.agentId === current)) return current
  return defaultAgentId(agents)
}

/**
 * 把本地缓存换成服务端标识。旧缓存可能是数字主键，也可能是旧版内置标识。
 */
export function resolveAgentKey(stored: string, agents: AgentItem[]): string {
  const current = stored.trim()
  if (!current || isLegacyBuiltinKey(current)) return ''
  const bySlug = agents.find((item) => item.agentId && item.agentId === current)
  if (bySlug) return bySlug.agentId
  if (/^\d+$/.test(current)) {
    const byId = agents.find((item) => String(item.id) === current && item.agentId)
    if (byId) return byId.agentId
    if (agents.length === 0) return current
  }
  return current
}

export async function listModels(): Promise<ModelItem[]> {
  const list = await listAllLlmModels()
  return list
    .filter((item) => isProviderEnabled(item.providerId))
    .map((item) => ({
      id: item.id,
      name: item.name,
      providerId: item.providerId,
      providerName: item.providerName || undefined,
      attachment: item.attachment
    }))
}
