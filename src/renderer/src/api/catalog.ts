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

/** 兜底智能体：没有用户偏好时取列表第一项（本机智能体没有服务端默认项）。 */
export function defaultAgentId(agents: AgentItem[]): string {
  return agents.find((item) => item.agentId)?.agentId || ''
}

export interface AgentItem {
  /** 列表内的数字标识，只用于前端 key 与缓存：本机包是数组序号，服务端列表是记录主键，都不参与业务判断。 */
  id: number
  /** 包 id，聊天请求、本机能力解析都用这个。 */
  agentId: string
  name: string
  description: string
  /** 头像 URL 或 data URI，包内没有头像时为空。 */
  avatar?: string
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
 * 服务端上的智能体（只剩给定时任务用的那部分）。
 * 智能体定义在本机包里，服务端只保留一份执行用的投影。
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
          avatar: typeof item.avatar === 'string' ? item.avatar.trim() : ''
        }
      ]
    })
  })
}

/**
 * 本地记住的标识仍可用就保留，否则退回列表第一项。
 * 智能体全部来自本机安装包，不再有服务端内置或全局兜底。
 */
export function usableAgentId(stored: string, agents: AgentItem[]): string {
  const current = resolveAgentKey(stored, agents)
  if (current && agents.some((item) => item.agentId === current)) return current
  return defaultAgentId(agents)
}

/**
 * 把本地缓存换算成包 id。旧缓存里的数字主键、旧版内置标识一律作废：
 * 数字是服务端主键，和本机包序号没有对应关系，硬映射会选中不相干的智能体。
 */
export function resolveAgentKey(stored: string, agents: AgentItem[]): string {
  const current = stored.trim()
  if (!current || isLegacyBuiltinKey(current) || /^\d+$/.test(current)) return ''
  return agents.find((item) => item.agentId === current)?.agentId || current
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
