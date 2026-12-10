import type { ScheduleRun, ScheduledTask } from '@shared/schedule'

/**
 * 任务严格按作用域归属过滤：
 * - 分组作用域按 workspaceId 精确匹配；
 * - 未分组作用域（0）只保留未归属任务，并按 clientId 限定本机：
 *   服务端的未归属任务不区分客户端，同一账号的其他电脑也会落到 0；
 * - 没有有效作用域（undefined）时返回空列表。
 */
export function scopeTasks(
  tasks: ScheduledTask[],
  workspaceId: number | undefined,
  clientId = ''
): ScheduledTask[] {
  if (workspaceId === undefined) return []
  if (workspaceId === 0) {
    return tasks.filter(
      (task) => (task.workspaceId ?? 0) === 0 && (!clientId || task.clientId === clientId)
    )
  }
  return tasks.filter((task) => task.workspaceId === workspaceId)
}

/**
 * 运行记录本身没有空间字段，只能按当前作用域可见的任务 id 过滤。
 * 当前接口一次返回全部记录，直接按 id 集合过滤即可。
 */
export function scopeRuns(runs: ScheduleRun[], tasks: ScheduledTask[]): ScheduleRun[] {
  const ids = new Set(tasks.map((task) => task.id))
  return runs.filter((run) => ids.has(run.taskId))
}
