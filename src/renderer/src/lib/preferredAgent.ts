/**
 * 本机的「默认智能体」：在「全部智能体」里设为默认后，新建会话优先用它。
 * 存两份标识：packageId 用来在智能体列表里标记「默认」，agentId 是聊天用的服务端标识。
 * 服务端也有 isDefault（管理员配的全局默认），这里只是用户偏好，压过服务端默认。
 */
const KEY = 'everycode.defaultAgent'

export interface PreferredAgent {
  agentId: string
  packageId: string
}

export function readPreferredAgent(): PreferredAgent {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<PreferredAgent>
    return {
      agentId: typeof parsed.agentId === 'string' ? parsed.agentId.trim() : '',
      packageId: typeof parsed.packageId === 'string' ? parsed.packageId.trim() : ''
    }
  } catch {
    return { agentId: '', packageId: '' }
  }
}

export function setPreferredAgent(value: PreferredAgent): void {
  try {
    if (!value.agentId.trim() && !value.packageId.trim()) localStorage.removeItem(KEY)
    else
      localStorage.setItem(
        KEY,
        JSON.stringify({ agentId: value.agentId.trim(), packageId: value.packageId.trim() })
      )
  } catch {
    // 本机存储不可用时忽略，按服务端默认走。
  }
}

/** 存着的默认项还在当前智能体列表里才算数，卸载或改标识后自动失效。 */
export function resolvePreferredAgent(agents: Array<{ agentId: string }>): string {
  const { agentId } = readPreferredAgent()
  return agentId && agents.some((agent) => agent.agentId === agentId) ? agentId : ''
}
