/**
 * 一次 tick 的编排：先刷新任务，再让服务端领取到点运行，最后对齐任务信息。
 *
 * 单独抽出来是为了能直接回归：
 * - 必须用最新任务列表（本地缓存可能是刚新建/改过提示词之前的旧版本）；
 * - 服务端返回的运行找不到对应任务时，刷新一次再对齐；
 * - 刷新后仍找不到的运行要结束成失败，不能一直停在 running；
 * - 换账号后任何一步都不再继续，也不写服务端。
 *
 * 这里不重复实现任务匹配：对齐逻辑由调用方注入（与每次 tick 使用的是同一份）。
 */

export interface TickTask {
  id: string
}

export interface TickRun {
  id: string
  taskId: string
}

export interface TickFire<T extends TickTask, R extends TickRun> {
  task: T
  run: R
}

export interface TickResult<T extends TickTask, R extends TickRun> {
  fires: TickFire<T, R>[]
  missing: R[]
}

export interface TickStepDeps<T extends TickTask, R extends TickRun> {
  /** 当前身份是否仍然有效。 */
  alive: () => boolean
  /** 拉取最新任务列表。 */
  refresh: () => Promise<T[]>
  /** 调服务端 tick，用给定任务列表补齐任务信息。 */
  tick: (tasks: T[]) => Promise<TickResult<T, R>>
  /** 出现未知运行时：重新拉任务后再对齐一次。 */
  alignMissing: (missing: R[]) => Promise<TickResult<T, R>>
  /** 刷新后仍找不到任务的运行：结束成失败。 */
  endUnknown: (run: R) => Promise<void>
}

export interface TickStepResult<T extends TickTask, R extends TickRun> extends TickResult<T, R> {
  /** 被结束成失败的运行条数。 */
  ended: number
  /** 过程中身份变更，本次结果应整体丢弃。 */
  aborted: boolean
}

export async function runTickStep<T extends TickTask, R extends TickRun>(
  deps: TickStepDeps<T, R>
): Promise<TickStepResult<T, R>> {
  const aborted: TickStepResult<T, R> = { fires: [], missing: [], ended: 0, aborted: true }
  if (!deps.alive()) return aborted
  // 每次都重新拉：任务可能在页面上刚新建或改过提示词。
  const tasks = await deps.refresh()
  if (!deps.alive()) return aborted
  const result = await deps.tick(tasks)
  if (!deps.alive()) return aborted
  if (result.missing.length === 0) return { ...result, ended: 0, aborted: false }
  // 本地还没见过这个任务（例如其他设备刚创建并领取）：刷新一次再对齐。
  const retried = await deps.alignMissing(result.missing)
  if (!deps.alive()) return aborted
  let ended = 0
  for (const run of retried.missing) {
    if (!deps.alive()) return aborted
    await deps.endUnknown(run)
    ended += 1
  }
  return { fires: [...result.fires, ...retried.fires], missing: [], ended, aborted: false }
}
