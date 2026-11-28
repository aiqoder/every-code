import { isLegacyBuiltinKey } from '@shared/builtinAgent'

/**
 * 本机的「默认智能体」：在能力中心里设为默认后，新建会话与提交说明优先用它。
 * 包 id 同时是聊天请求和本机能力解析的标识，只存这一份，不再绕服务端主键。
 */
const KEY = 'everycode.defaultAgent'
/** 旧客户端记「最近一次选择」的全局键，已由默认智能体取代。 */
const LEGACY_KEY = 'everycode.agentId'

/** 读本机默认智能体。旧值里还带过 packageId，读的时候一并兼容。 */
export function readPreferredAgentId(): string {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '{}') as {
      agentId?: unknown
      packageId?: unknown
    }
    const raw = typeof parsed.agentId === 'string' ? parsed.agentId : parsed.packageId
    return typeof raw === 'string' ? raw.trim() : ''
  } catch {
    return ''
  }
}

export function setPreferredAgentId(agentId: string): void {
  const id = agentId.trim()
  try {
    if (!id) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify({ agentId: id }))
  } catch {
    // 本机存储不可用时忽略，按列表第一项走。
  }
}

/** 存着的默认项还在当前智能体列表里才算数，卸载或改标识后自动失效。 */
export function resolvePreferredAgent(agents: Array<{ agentId: string }>): string {
  const id = readPreferredAgentId()
  return id && agents.some((agent) => agent.agentId === id) ? id : ''
}

/**
 * 旧客户端把「最近一次选择」记在 everycode.agentId。启动时并入默认智能体并删掉旧键：
 * 数字主键与旧版内置标识直接丢弃，它们和本机包 id 没有对应关系。
 */
export function migrateLegacyAgentChoice(): void {
  try {
    const legacy = (localStorage.getItem(LEGACY_KEY) || '').trim()
    localStorage.removeItem(LEGACY_KEY)
    if (!legacy || /^\d+$/.test(legacy) || isLegacyBuiltinKey(legacy)) return
    if (!readPreferredAgentId()) setPreferredAgentId(legacy)
  } catch {
    // 本机存储不可用时无事可做。
  }
}
