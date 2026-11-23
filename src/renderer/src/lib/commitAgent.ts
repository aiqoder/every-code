import type { AgentItem } from '@/api/catalog'

/**
 * 提交说明智能体的本地选择。
 *
 * 智能体本身（名称、系统提示词）全部在服务端后台配置；客户端只记「用哪一个」。
 * 没有手动选过时优先命中后台约定的 git-engineer，其次留空由用户去设置里选。
 */
const storageKey = 'everycode.commitAgentId'
const defaultAgentId = 'git-engineer'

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
  const fallback = agents.find((item) => item.agentId === defaultAgentId)
  return fallback?.agentId || ''
}
