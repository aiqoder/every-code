import { sdkCall } from '@/lib/sdk'
import type { ScheduleRunFinishInput } from 'chengzi-agent-sdk/browser'
import { DEFAULT_AGENT_LABEL, isLegacyBuiltinKey } from '@shared/builtinAgent'
import {
  computeNextRun,
  enableBody,
  finishRunBody,
  normalizeRule,
  resolveTicks,
  todayYmd,
  type ScheduleDraft,
  type ScheduleFire,
  type ScheduleRun,
  type ScheduleRunPatch,
  type ScheduledTask
} from '@shared/schedule'

interface SaveTaskReq extends ScheduleDraft {
  clientId: string
  nextRunAt: string
  anchorDate: string
}

/** 客户端计算下次执行时间：服务端透传存储，daily 任务不自动执行。 */
function planNextRun(draft: ScheduleDraft): { nextRunAt: string; anchorDate: string } {
  if (draft.kind === 'daily') return { nextRunAt: '', anchorDate: '' }
  const anchorDate =
    draft.rule.repeat === 'biweekly' ? draft.rule.startDate || todayYmd(new Date()) : ''
  const next = computeNextRun(draft.rule, new Date(), anchorDate)
  return { nextRunAt: next ? next.toISOString() : '', anchorDate }
}

/** 服务端 VO 到本地类型的字段归一。 */
function toTask(raw: Partial<ScheduledTask> & Record<string, unknown>): ScheduledTask | null {
  if (typeof raw.id !== 'string' || !raw.id) return null
  const rule = raw.rule
  if (!rule || typeof rule !== 'object') return null
  const agentId = typeof raw.agentId === 'string' ? raw.agentId : ''
  // 旧任务用 eb_agent_ 前缀的已下线内置智能体：置空交给服务端用管理员默认项。
  const legacy = isLegacyBuiltinKey(agentId)
  return {
    id: raw.id,
    workspaceId: optionalId(raw.workspaceId),
    clientId: typeof raw.clientId === 'string' ? raw.clientId : '',
    kind: raw.kind === 'daily' ? 'daily' : 'scheduled',
    name: typeof raw.name === 'string' ? raw.name : '',
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    agentId: legacy ? '' : agentId,
    agentName: legacy
      ? DEFAULT_AGENT_LABEL
      : typeof raw.agentName === 'string'
        ? raw.agentName
        : '',
    modelId: typeof raw.modelId === 'number' && raw.modelId > 0 ? raw.modelId : null,
    workspace: typeof raw.workspace === 'string' ? raw.workspace : '',
    rule: normalizeRule(rule),
    enabled: raw.enabled !== false,
    anchorDate: typeof raw.anchorDate === 'string' ? raw.anchorDate : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    nextRunAt: typeof raw.nextRunAt === 'string' && raw.nextRunAt ? raw.nextRunAt : null,
    lastRunAt: typeof raw.lastRunAt === 'string' && raw.lastRunAt ? raw.lastRunAt : null,
    lastStatus:
      raw.lastStatus === 'running' ||
      raw.lastStatus === 'success' ||
      raw.lastStatus === 'failed' ||
      raw.lastStatus === 'waiting'
        ? raw.lastStatus
        : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : ''
  }
}

/** 服务端 workspaceId 原样保留：0 表示未分组，缺省表示旧数据没带归属。 */
function optionalId(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isInteger(parsed) || parsed < 0) return undefined
  return parsed
}

function isRunStatus(value: unknown): value is ScheduleRun['status'] {
  return value === 'running' || value === 'success' || value === 'failed' || value === 'waiting'
}

function toRun(raw: Record<string, unknown>): ScheduleRun | null {
  if (typeof raw.id !== 'string' || typeof raw.taskId !== 'string') return null
  if (!isRunStatus(raw.status)) return null
  const conversation = raw.conversationId
  return {
    id: raw.id,
    taskId: raw.taskId,
    taskName: typeof raw.taskName === 'string' ? raw.taskName : '',
    agentName: typeof raw.agentName === 'string' ? raw.agentName : '',
    status: raw.status,
    trigger: raw.trigger === 'manual' ? 'manual' : 'schedule',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    finishedAt: typeof raw.finishedAt === 'string' && raw.finishedAt ? raw.finishedAt : null,
    durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : null,
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    error: typeof raw.error === 'string' ? raw.error : '',
    conversationId: typeof conversation === 'number' && conversation > 0 ? conversation : null,
    archived: raw.archived === true
  }
}

export function listScheduleTasks(workspaceId?: number): Promise<ScheduledTask[]> {
  return sdkCall((client) => client.schedules.listTasks(workspaceId)).then((rows) =>
    rows.flatMap((item) => {
      const task = toTask(item as unknown as Record<string, unknown>)
      return task ? [task] : []
    })
  )
}

export function listScheduleRuns(workspaceId?: number): Promise<ScheduleRun[]> {
  return sdkCall((client) => client.schedules.listRuns(workspaceId)).then((rows) =>
    rows.flatMap((item) => {
      const run = toRun(item as unknown as Record<string, unknown>)
      return run ? [run] : []
    })
  )
}

export function saveScheduleTask(draft: ScheduleDraft, clientId: string): Promise<ScheduledTask> {
  const plan = planNextRun(draft)
  const body = { ...draft, clientId, ...plan } satisfies SaveTaskReq
  return sdkCall((client) => client.schedules.saveTask(body), { method: 'write' }).then((data) => {
    const task = toTask(data as unknown as Record<string, unknown>)
    if (!task) throw new Error('保存任务返回数据无效')
    return task
  })
}

export function deleteScheduleTasks(ids: string[]): Promise<void> {
  return sdkCall((client) => client.schedules.deleteTasks(ids), { method: 'write' }).then(
    () => undefined
  )
}

export function setScheduleTaskEnabled(
  id: string,
  enabled: boolean,
  nextRunAt?: string
): Promise<void> {
  const body = enableBody(enabled, nextRunAt)
  return sdkCall((client) => client.schedules.setTaskEnabled(id, body), {
    method: 'write'
  }).then(() => undefined)
}

/**
 * tick 接口只返回运行记录，任务信息由本地任务列表补齐。
 * 对不上的运行交给调用方处理，避免已经领取的运行永远停在 running。
 */
export function tickSchedules(
  clientId: string,
  tasks: ScheduledTask[]
): Promise<{ fires: ScheduleFire[]; missing: ScheduleRun[] }> {
  return sdkCall((client) => client.schedules.tick(clientId), { method: 'write' }).then((rows) => {
    const runs = rows.flatMap((item) => {
      const run = toRun(item as unknown as Record<string, unknown>)
      return run ? [run] : []
    })
    return resolveTicks(runs, tasks)
  })
}

export function runScheduleNow(task: ScheduledTask): Promise<ScheduleFire> {
  return sdkCall((client) => client.schedules.runNow(task.id), { method: 'write' }).then((data) => {
    const run = toRun(data as unknown as Record<string, unknown>)
    if (!run) throw new Error('运行任务返回数据无效')
    return { task, run }
  })
}

export function finishScheduleRun(
  runId: string,
  patch: ScheduleRunPatch,
  nextRunAt?: string
): Promise<void> {
  // undefined 省略由服务端保持计划；'' 显式清空，表示客户端算不出后续执行。
  const body = finishRunBody(patch, nextRunAt) as unknown as ScheduleRunFinishInput
  return sdkCall((client) => client.schedules.finishRun(runId, body), {
    method: 'write'
  }).then(() => undefined)
}

export function archiveScheduleRuns(ids: string[], archived: boolean): Promise<void> {
  return sdkCall((client) => client.schedules.archiveRuns(ids, archived), {
    method: 'write'
  }).then(() => undefined)
}

export function deleteScheduleRuns(ids: string[]): Promise<void> {
  return sdkCall((client) => client.schedules.deleteRuns(ids), { method: 'write' }).then(
    () => undefined
  )
}
