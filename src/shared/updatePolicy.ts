/**
 * 自动更新策略的纯逻辑：时间窗与线路排序，抽出来方便单测。
 * 不引用 electron，也不读写进程状态。
 */

/** 后台静默下载允许启动的时间窗：[08:00, 20:00) 本地时间。 */
export const AUTO_UPDATE_START_HOUR = 8
export const AUTO_UPDATE_END_HOUR = 20

export function isAutoUpdateWindow(date: Date): boolean {
  const hour = date.getHours()
  return hour >= AUTO_UPDATE_START_HOUR && hour < AUTO_UPDATE_END_HOUR
}

/**
 * 距离下一次窗口开启（严格的未来时间）的毫秒数。
 * 已在窗口内时返回明天 08:00 的距离——用于「这次跑完，排到下一个窗口」。
 */
export function msUntilNextWindow(date: Date): number {
  const next = new Date(date)
  next.setHours(AUTO_UPDATE_START_HOUR, 0, 0, 0)
  if (next.getTime() <= date.getTime()) next.setDate(next.getDate() + 1)
  return next.getTime() - date.getTime()
}

/**
 * 按探测耗时排序可用线路：快的在前，耗时的排后面。
 * 耗时相同保持入参顺序（V8 的 sort 是稳定排序），因此直连仍享有同延迟时的优先级。
 */
export function orderFeedsByLatency(
  feeds: readonly string[],
  latencyMs: ReadonlyMap<string, number>
): string[] {
  return feeds
    .filter((feed) => latencyMs.has(feed))
    .sort((left, right) => (latencyMs.get(left) ?? 0) - (latencyMs.get(right) ?? 0))
}
