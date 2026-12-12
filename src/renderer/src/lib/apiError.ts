import { ChengziApiError } from 'chengzi-agent-sdk/browser'

/**
 * 服务端错误的可读文案。
 *
 * 服务端失败信封形如 { code: 1, msg: "删除大模型失败", sysMsg: "模型不存在" }：
 * msg 是给人看的一句笼统话，真正的失败原因在 sysMsg（模型不存在 / 无权删除该模型 /
 * 数据库错误……）。SDK 抛错时 message 只取 msg，直接展示就是「删除大模型失败」这种
 * 看不出为什么的提示，所以这里把 sysMsg 拼在冒号后面。
 */
export function apiErrorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err ?? '')
  const detail = errorDetail(err)
  if (!message) return detail || '请求失败'
  if (!detail || detail === message || message.includes(detail)) return message
  return `${message}：${detail}`
}

/** sysMsg 原文；没有就退回空串。 */
export function errorDetail(err: unknown): string {
  if (err instanceof ChengziApiError) {
    const raw = (err as unknown as { sysMsg?: unknown }).sysMsg
    return typeof raw === 'string' ? raw.trim() : ''
  }
  const raw = (err as { sysMsg?: unknown } | null)?.sysMsg
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * 这条记录在服务端已经不在了（重复删除、列表过期、在别处已删）。
 *
 * 服务端删除接口是「查不到就报错」而不是幂等的：GET 到旧列表后再删一次，
 * 会拿到 模型不存在 / 供应商不存在。这种失败对用户没有意义——他要的结果
 * （这条不存在了）已经达成，界面应该刷新列表，而不是留一行点不掉的幽灵数据。
 */
export function isGoneError(err: unknown): boolean {
  const text = [errorDetail(err), err instanceof Error ? err.message : ''].join(' ')
  return /不存在|not found|not exist/i.test(text)
}
