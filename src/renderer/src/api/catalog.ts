import type { AgentView } from 'chengzi-agent-sdk'
import { listAllLlmModels } from '@/api/llm'
import { listVisibleAgents } from '@/api/agents'
import { ensureClientId } from '@/lib/clientId'
import { isProviderEnabled } from '@/lib/providerEnabled'
import { DEFAULT_AGENT_LABEL, isLegacyBuiltinKey } from '@shared/builtinAgent'

export { DEFAULT_AGENT_LABEL }

/** 兜底名称：还没选中智能体时展示。 */
export function agentLabel(agents: AgentItem[], agentId: string): string {
  const id = agentId.trim()
  if (!id) return DEFAULT_AGENT_LABEL
  const hit = agents.find((item) => item.agentId === id)
  return hit?.name || DEFAULT_AGENT_LABEL
}

/** 兜底智能体：没有用户偏好时取列表第一项。 */
export function defaultAgentId(agents: AgentItem[]): string {
  return agents.find((item) => item.agentId)?.agentId || ''
}

/** 服务端下发的技能：folder 是本机绝对路径，运行时直接读。 */
export interface AgentSkillItem {
  name: string
  description: string
  folder: string
}

export interface AgentItem {
  /** 服务端记录主键，编辑/删除/绑定都用它。 */
  id: number
  /** 智能体业务标识，聊天请求与定时任务用这个。 */
  agentId: string
  name: string
  description: string
  avatar?: string
  /** 归属客户端；为空表示控制台共享智能体。 */
  clientId: string
  isDefault: boolean
  isGlobal: boolean
  skills: AgentSkillItem[]
}

export interface ModelItem {
  id: number
  name: string
  providerId?: number
  providerName?: string
  /** 是否支持图片 / 文件附件；不支持时前端要先拦住，别等服务端报错。 */
  attachment?: boolean
}

function toAgentItem(agent: AgentView): AgentItem {
  return {
    id: agent.id,
    agentId: typeof agent.agentId === 'string' ? agent.agentId.trim() : '',
    name: agent.name || '',
    description: agent.description || '',
    avatar: typeof agent.avatar === 'string' ? agent.avatar.trim() : '',
    clientId: typeof agent.clientId === 'string' ? agent.clientId : '',
    isDefault: agent.isDefault === true,
    isGlobal: agent.isGlobal === true,
    skills: (Array.isArray(agent.skills) ? agent.skills : []).map((skill) => ({
      name: skill.name || '',
      description: skill.description || '',
      folder: typeof skill.folder === 'string' ? skill.folder : ''
    }))
  }
}

/**
 * 定时任务可选的智能体 = 本机 clientId 的智能体。
 * 共享智能体可能引用别的客户端的技能目录，本机不一定能读。
 * 聊天页不限制：它直接选服务端下发的全部智能体（listServerAgents）。
 */
export async function listAgents(): Promise<AgentItem[]> {
  const clientId = ensureClientId()
  const list = await listVisibleAgents()
  return list.filter((agent) => (agent.clientId ?? '') === clientId).map(toAgentItem)
}

/** 服务端下发的全部可见智能体（自有 + 共享），聊天选择器和设置页用。 */
export async function listServerAgents(): Promise<AgentItem[]> {
  const list = await listVisibleAgents()
  return list.map(toAgentItem)
}

/**
 * 本地记住的标识仍可用就保留，否则退回列表第一项。
 */
export function usableAgentId(stored: string, agents: AgentItem[]): string {
  const current = resolveAgentKey(stored, agents)
  if (current && agents.some((item) => item.agentId === current)) return current
  return defaultAgentId(agents)
}

/**
 * 把本地缓存换算成业务标识。旧缓存里的数字主键、旧版内置标识一律作废：
 * 数字是服务端主键，和 agentId 没有对应关系，硬映射会选中不相干的智能体。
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
