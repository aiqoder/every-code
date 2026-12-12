import type { AgentView } from 'chengzi-agent-sdk'
import { listAllLlmModels } from '@/api/llm'
import { listVisibleAgents } from '@/api/agents'
import { agentRunnableHere, agentSkillFolders } from '@/lib/agentUsability'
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
  /** websocket 技能在客户端本地执行，folder 指向具体某台机器的目录。 */
  protocol?: string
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
  /** 是否支持推理（思考）。false 时不允许选思考强度。 */
  reasoning?: boolean
  /** 模型允许的思考档位（如 low / high / max），空数组表示只跟随默认。 */
  reasoningOptions?: string[]
  /** 输入上下文上限（token）。0 表示不限制，不可再指定更小的窗口。 */
  inputContextLimit?: number
  /** 输出上下文预留（token）。0 表示按窗口自动预留。 */
  outputContextLimit?: number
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
      protocol: typeof skill.protocol === 'string' ? skill.protocol : '',
      folder: typeof skill.folder === 'string' ? skill.folder : ''
    }))
  }
}

/** 服务端下发的全部可见智能体（自有 + 共享）。不过滤，控制台/排障用。 */
export async function listServerAgents(): Promise<AgentItem[]> {
  const list = await listVisibleAgents()
  return list.map(toAgentItem)
}

/**
 * 本机能用的智能体。列表页、聊天选择器、@ 召唤都走这里。
 *
 * 服务端按账号返回全部设备的智能体，直接平铺会把别台电脑装出来的条目也列进来：
 * - 别的 clientId 名下的条目：本机拿不到它们的技能目录，不该出现；
 * - 共享桶（clientId='')里被历史数据写入了某台机器绝对路径的条目：同上。
 *
 * 规则：本机 clientId 名下的条目一律保留（用户自己的，哪怕技能目录被删也还要能管理），
 * 其余条目只有在技能目录本机都存在时才保留。目录检查走主进程一次 IPC，
 * 非桌面环境（无 bridge）时退化为不过滤。
 */
export async function listRunnableAgents(): Promise<AgentItem[]> {
  const items = await listServerAgents()
  const clientId = ensureClientId()
  const candidates = items.filter((item) => !(clientId && item.clientId === clientId))
  const folders = new Set(candidates.flatMap((item) => agentSkillFolders(item)))
  if (!folders.size) return items
  const bridge = window.api?.loop
  if (!bridge?.isDirectory) return items
  const exists = new Set<string>()
  await Promise.all(
    [...folders].map(async (folder) => {
      const ok = await bridge.isDirectory(folder).catch(() => false)
      if (ok) exists.add(folder)
    })
  )
  return items.filter((item) => {
    if (clientId && item.clientId === clientId) return true
    return agentRunnableHere(item, (folder) => exists.has(folder))
  })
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
      attachment: item.attachment,
      reasoning: item.reasoning,
      reasoningOptions: item.reasoningOptions,
      inputContextLimit: item.inputContextLimit,
      outputContextLimit: item.outputContextLimit
    }))
}
