/**
 * 旧版本内置智能体在客户端侧的遗留约定。
 * 内置智能体已改为管理员在服务端后台配置的全局智能体，客户端只做标识迁移。
 */

/** 旧客户端内置智能体标识前缀，聊天请求里出现时按「未指定」处理，交给服务端默认智能体。 */
export const LEGACY_BUILTIN_PREFIX = 'eb_agent_'

/** 界面上没有绑定名称时的中性默认名称。 */
export const DEFAULT_AGENT_LABEL = '默认智能体'

/** 标识是否指向旧版内置智能体。 */
export function isLegacyBuiltinKey(id: string): boolean {
  return id.trim().startsWith(LEGACY_BUILTIN_PREFIX)
}
