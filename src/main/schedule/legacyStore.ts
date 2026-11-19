/**
 * 旧版本本地定时任务（userData/schedules.json）的只读解析。
 *
 * 旧版本把任务和运行记录都放在本机 JSON 里；升级后任务改存服务端。
 * 这里只负责把旧文件归一成可迁移的数据，不读写文件、不依赖 Electron，
 * 方便用 fixture 直接测试。调用方负责读取文件并把结果交给渲染进程。
 */
import type {
  LegacyScheduleSnapshot,
  LegacyScheduleTask,
  ScheduleRule,
  ScheduleRunStatus
} from '../../shared/schedule'

const defaultRuleValues: ScheduleRule = {
  repeat: 'daily',
  intervalMinutes: 60,
  time: '09:00',
  onceAt: '',
  weekdays: [1, 2, 3, 4, 5],
  monthDays: [1],
  month: 1,
  day: 1,
  startDate: '',
  endDate: ''
}

/** 解析旧版 schedules.json。入参可以是 undefined（文件不存在或读取失败）。 */
export function parseLegacySchedules(input: unknown): LegacyScheduleSnapshot {
  const raw = asRecord(input)
  const taskList = Array.isArray(raw.tasks) ? raw.tasks : []
  const runList = Array.isArray(raw.runs) ? raw.runs : []
  const tasks: LegacyScheduleTask[] = []
  let invalid = 0
  for (const item of taskList) {
    const task = coerceTask(item)
    if (task) tasks.push(task)
    else invalid += 1
  }
  return { tasks, invalid, runs: runList.length }
}

function coerceTask(input: unknown): LegacyScheduleTask | null {
  const raw = asRecord(input)
  const legacyId = text(raw.id).trim()
  if (!legacyId) return null
  const rule = coerceRule(raw.rule)
  if (!rule) return null
  return {
    legacyId,
    name: text(raw.name).slice(0, 80),
    prompt: text(raw.prompt).slice(0, 8000),
    agentId: text(raw.agentId).slice(0, 80),
    agentName: text(raw.agentName).slice(0, 80),
    modelId: positiveInt(raw.modelId),
    workspace: text(raw.workspace).slice(0, 500),
    rule,
    enabled: raw.enabled !== false,
    anchorDate: text(raw.anchorDate),
    createdAt: text(raw.createdAt),
    updatedAt: text(raw.updatedAt),
    lastRunAt: text(raw.lastRunAt) || null,
    lastStatus: isStatus(raw.lastStatus) ? raw.lastStatus : null,
    lastError: text(raw.lastError).slice(0, 2000)
  }
}

function coerceRule(input: unknown): ScheduleRule | null {
  const raw = asRecord(input)
  if (!isRepeat(raw.repeat)) return null
  return {
    repeat: raw.repeat,
    intervalMinutes: clampInt(
      raw.intervalMinutes,
      5,
      7 * 24 * 60,
      defaultRuleValues.intervalMinutes
    ),
    time: clock(raw.time) || defaultRuleValues.time,
    onceAt: text(raw.onceAt),
    weekdays: intList(raw.weekdays, 1, 7),
    monthDays: intList(raw.monthDays, 1, 31),
    month: clampInt(raw.month, 1, 12, defaultRuleValues.month),
    day: clampInt(raw.day, 1, 31, defaultRuleValues.day),
    startDate: text(raw.startDate),
    endDate: text(raw.endDate)
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function positiveInt(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isInteger(parsed) || parsed <= 0) return null
  return parsed
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

function intList(value: unknown, min: number, max: number): number[] {
  if (!Array.isArray(value)) return []
  const found = new Set<number>()
  for (const item of value) {
    const parsed = typeof item === 'number' ? item : typeof item === 'string' ? Number(item) : NaN
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) continue
    found.add(parsed)
  }
  return [...found].sort((a, b) => a - b)
}

function clock(value: unknown): string {
  if (typeof value !== 'string') return ''
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return ''
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return ''
  return `${String(hour).padStart(2, '0')}:${match[2]}`
}

function isStatus(value: unknown): value is ScheduleRunStatus {
  return value === 'running' || value === 'success' || value === 'failed' || value === 'waiting'
}

function isRepeat(value: unknown): value is ScheduleRule['repeat'] {
  return (
    value === 'interval' ||
    value === 'once' ||
    value === 'daily' ||
    value === 'weekly' ||
    value === 'biweekly' ||
    value === 'monthly' ||
    value === 'yearly'
  )
}
