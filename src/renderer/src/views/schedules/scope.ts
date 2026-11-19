import type { ScheduleRun, ScheduledTask } from '@shared/schedule'

/**
 * 任务严格按空间归属过滤：没有有效空间 ID 时不返回任何任务。
 * 归属为 0 或缺失的旧任务不再显示在每个空间里，改由旧版本迁移按执行目录归位。
 */
export function scopeTasks(
  tasks: ScheduledTask[],
  workspaceId: number | undefined
): ScheduledTask[] {
  if (!workspaceId) return []
  return tasks.filter((task) => task.workspaceId === workspaceId)
}

/**
 * 运行记录本身没有空间字段，只能按当前空间可见的任务 id 过滤。
 * 当前接口一次返回全部记录，直接按 id 集合过滤即可。
 */
export function scopeRuns(runs: ScheduleRun[], tasks: ScheduledTask[]): ScheduleRun[] {
  const ids = new Set(tasks.map((task) => task.id))
  return runs.filter((run) => ids.has(run.taskId))
}
