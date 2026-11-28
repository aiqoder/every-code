/**
 * 旧版本内置智能体在客户端侧的遗留约定。
 * 内置智能体与全局智能体都已下线，智能体改为「能力中心」安装的包；这里只做旧标识作废。
 */

/** 旧客户端内置智能体标识前缀，聊天与任务请求里出现时按「未指定」处理。 */
export const LEGACY_BUILTIN_PREFIX = 'eb_agent_'

/** 界面上没有绑定名称时的中性默认名称。 */
export const DEFAULT_AGENT_LABEL = '默认智能体'

/** 标识是否指向旧版内置智能体。 */
export function isLegacyBuiltinKey(id: string): boolean {
  return id.trim().startsWith(LEGACY_BUILTIN_PREFIX)
}
