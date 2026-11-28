import type { AgentItem } from '@/api/catalog'
import { resolvePreferredAgent } from '@/lib/preferredAgent'

/**
 * 提交说明智能体的本地选择。
 *
 * 智能体定义（名称、系统提示词）都在本机安装包里，客户端只记「用哪一个」。
 * 没有手动选过时跟随「默认智能体」，再没有就取列表第一项。
 */
const storageKey = 'everycode.commitAgentId'

export function readCommitAgentId(): string {
  return localStorage.getItem(storageKey) || ''
}

export function saveCommitAgentId(agentId: string): void {
  const value = agentId.trim()
  if (value) localStorage.setItem(storageKey, value)
  else localStorage.removeItem(storageKey)
}

/** 在当前可见智能体里确定实际使用的那一个；都没有返回空串。 */
export function resolveCommitAgentId(agents: AgentItem[]): string {
  const stored = readCommitAgentId()
  if (stored && agents.some((item) => item.agentId === stored)) return stored
  return resolvePreferredAgent(agents) || agents.find((item) => item.agentId)?.agentId || ''
}
