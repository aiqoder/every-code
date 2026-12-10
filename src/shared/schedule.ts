export type ScheduleRepeat =
  'interval' | 'once' | 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly'

/** 任务类别：daily 待办任务（只能手动执行），scheduled 定时任务（按计划自动执行）。 */
export type TaskKind = 'daily' | 'scheduled'

export type ScheduleRunStatus = 'running' | 'success' | 'failed' | 'waiting'

export type ScheduleTrigger = 'schedule' | 'manual'

export interface ScheduleRule {
  repeat: ScheduleRepeat
  /** 间隔任务的步长，单位分钟，最短 5 分钟。 */
  intervalMinutes: number
  /** 每天 / 每周 / 每月 / 每年的钟点，HH:mm。 */
  time: string
  /** 单次任务的执行时刻，ISO。 */
  onceAt: string
  /** 1 是周一，7 是周日。 */
  weekdays: number[]
  monthDays: number[]
  /** 每年任务的月份，1-12。 */
  month: number
  day: number
  startDate: string
  endDate: string
}

export interface ScheduleDraft {
  id?: string
  /** 所属工作空间 ID。旧模板没有这个字段，保存时沿用当前空间。 */
  workspaceId?: number
  kind: TaskKind
  name: string
  prompt: string
  agentId: string
  agentName: string
  modelId: number | null
  workspace: string
  rule: ScheduleRule
  enabled: boolean
}

export interface ScheduledTask {
  id: string
  /** 所属工作空间 ID。0 表示未分组，旧任务也可能是 0 或缺失，按服务端返回原样保留。 */
  workspaceId?: number
  /** 归属客户端。未分组任务不区分空间，只能靠它把其他电脑的任务挡在外面。 */
  clientId?: string
  kind: TaskKind
  name: string
  prompt: string
  agentId: string
  agentName: string
  modelId: number | null
  workspace: string
  rule: ScheduleRule
  enabled: boolean
  /** 每双周的对齐日期，YYYY-MM-DD。 */
  anchorDate: string
  createdAt: string
  updatedAt: string
  nextRunAt: string | null
  lastRunAt: string | null
  lastStatus: ScheduleRunStatus | null
  lastError: string
}

export interface ScheduleRun {
  id: string
  taskId: string
  taskName: string
  agentName: string
  status: ScheduleRunStatus
  trigger: ScheduleTrigger
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  summary: string
  error: string
  conversationId: number | null
  archived: boolean
}

export interface ScheduleRunPatch {
  status: Exclude<ScheduleRunStatus, 'running'>
  summary?: string
  error?: string
  conversationId?: number | null
}

/** 旧版本本机 schedules.json 里可迁移的任务。旧任务没有 kind，一律按计划任务处理。 */
export interface LegacyScheduleTask {
  /** 旧文件里的任务 id，用于幂等标记和去重。 */
  legacyId: string
  name: string
  prompt: string
  agentId: string
  agentName: string
  modelId: number | null
  workspace: string
  rule: ScheduleRule
  enabled: boolean
  anchorDate: string
  createdAt: string
  updatedAt: string
  lastRunAt: string | null
  lastStatus: ScheduleRunStatus | null
  lastError: string
}

export interface LegacyScheduleSnapshot {
  tasks: LegacyScheduleTask[]
  /** 有记录但缺 id 或规则无法识别，被跳过的条目数。 */
  invalid: number
  /** 旧文件里历史运行记录的数量。只统计，不迁移到服务端。 */
  runs: number
}

export interface LegacyScheduleRead extends LegacyScheduleSnapshot {
  fileFound: boolean
  filePath: string
}

/**
 * 旧任务转成新草稿：旧版本没有 kind，一律按计划任务迁移。
 * 默认停用，避免升级后未经确认就按旧时间自动执行。
 */
export function legacyTaskDraft(
  task: LegacyScheduleTask,
  workspaceId: number,
  options: { enabled?: boolean } = {}
): ScheduleDraft {
  return {
    workspaceId,
    kind: 'scheduled',
    name: task.name,
    prompt: task.prompt,
    agentId: task.agentId,
    agentName: task.agentName,
    modelId: task.modelId,
    workspace: task.workspace,
    rule: { ...task.rule, weekdays: [...task.rule.weekdays], monthDays: [...task.rule.monthDays] },
    enabled: options.enabled ?? false
  }
}

/** 规则归一后参与去重的字段顺序固定，避免对象键顺序影响判断。 */
export function scheduleRuleKey(rule: ScheduleRule): string {
  const normalized = normalizeRule(rule)
  return JSON.stringify([
    normalized.repeat,
    normalized.intervalMinutes,
    normalized.time,
    normalized.onceAt,
    normalized.weekdays,
    normalized.monthDays,
    normalized.month,
    normalized.day,
    normalized.startDate,
    normalized.endDate
  ])
}

/**
 * 去重键：旧任务没有可沿用的服务端 id，只能按内容判断是否已经迁移过。
 * 名称/提示词/目录/智能体相同时，规则或模型不同仍是不同的计划，不能算重复。
 * enabled 不参与：导入默认暂停，启用状态不影响任务内容。
 */
export function legacyTaskKey(task: {
  name: string
  prompt: string
  workspace: string
  agentId: string
  modelId: number | null
  rule: ScheduleRule
}): string {
  return JSON.stringify([
    ...[task.name, task.prompt, task.workspace, task.agentId].map((item) => item.trim()),
    task.modelId ?? null,
    scheduleRuleKey(task.rule)
  ])
}

/**
 * 客户端算下一次执行时刻：服务器时区未必和客户端一致，启用任务时以本机为准。
 * 返回 ISO 字符串；没有后续执行时返回空串（显式清空，避免服务端再补算）。
 */
export function clientNextRunAt(rule: ScheduleRule, anchorDate: string, now = new Date()): string {
  const next = computeNextRun(rule, now, anchorDate)
  return next ? next.toISOString() : ''
}

/**
 * 结束运行的请求体。
 * - nextRunAt 为 undefined 时省略字段，由服务端保持原计划（手动运行）；
 * - '' 显式带上，表示客户端算不出后续执行，服务端要清空而不是补算。
 */
export function finishRunBody(
  patch: ScheduleRunPatch,
  nextRunAt?: string
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    status: patch.status,
    summary: patch.summary || '',
    error: patch.error || '',
    conversationId: patch.conversationId || undefined
  }
  if (nextRunAt !== undefined) body.nextRunAt = nextRunAt
  return body
}

/**
 * 启用/停用的请求体。nextRunAt 一律由客户端按本机时区计算：
 * 停用或算不出后续执行时传 ''，明确告诉服务端不要自行补算。
 */
export function enableBody(
  enabled: boolean,
  nextRunAt?: string
): { enabled: boolean; nextRunAt?: string } {
  const body: { enabled: boolean; nextRunAt?: string } = { enabled }
  if (nextRunAt !== undefined) body.nextRunAt = nextRunAt
  return body
}

export interface ScheduleFire {
  task: ScheduledTask
  run: ScheduleRun
}

/**
 * 把 tick 返回的运行记录和任务列表对上。
 * 找不到任务的运行不静默丢弃，交给调用方刷新后重试或结束成失败。
 */
export function resolveTicks(
  runs: ScheduleRun[],
  tasks: ScheduledTask[]
): { fires: ScheduleFire[]; missing: ScheduleRun[] } {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const fires: ScheduleFire[] = []
  const missing: ScheduleRun[] = []
  for (const run of runs) {
    const task = byId.get(run.taskId)
    if (task) fires.push({ task, run })
    else missing.push(run)
  }
  return { fires, missing }
}

export interface ScheduleState {
  tasks: ScheduledTask[]
  runs: ScheduleRun[]
  notify: boolean
}

export const repeatOptions: { value: ScheduleRepeat; label: string }[] = [
  { value: 'interval', label: '间隔' },
  { value: 'once', label: '单次' },
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'biweekly', label: '每双周' },
  { value: 'monthly', label: '每月' },
  { value: 'yearly', label: '每年' }
]

const weekdayShort = ['', '一', '二', '三', '四', '五', '六', '日']

export function defaultRule(): ScheduleRule {
  return {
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
}

export function blankDraft(): ScheduleDraft {
  return {
    kind: 'scheduled',
    name: '',
    prompt: '',
    agentId: '',
    agentName: '',
    modelId: null,
    workspace: '',
    rule: defaultRule(),
    enabled: true
  }
}

/**
 * 把服务端返回的规则补齐成 ScheduleRule。
 * 待办任务的规则字段全空（weekdays/monthDays 为 null），直接用于渲染会崩，这里统一归一。
 */
export function normalizeRule(input: unknown): ScheduleRule {
  const raw = asRecord(input)
  return {
    repeat: isRepeat(raw.repeat) ? raw.repeat : 'daily',
    intervalMinutes: clampInt(raw.intervalMinutes, 5, 7 * 24 * 60, 60),
    time: clock(raw.time) || '09:00',
    onceAt: instant(raw.onceAt),
    weekdays: intList(raw.weekdays, 1, 7),
    monthDays: intList(raw.monthDays, 1, 31),
    month: clampInt(raw.month, 1, 12, 1),
    day: clampInt(raw.day, 1, 31, 1),
    startDate: ymd(raw.startDate),
    endDate: ymd(raw.endDate)
  }
}

export function prepareDraft(input: unknown): ScheduleDraft {
  const raw = asRecord(input)
  const rule = normalizeRule(raw.rule)
  const draft: ScheduleDraft = {
    kind: isKind(raw.kind) ? raw.kind : 'scheduled',
    name: clip(raw.name, 80),
    prompt: clip(raw.prompt, 8000),
    agentId: clip(raw.agentId, 80),
    agentName: clip(raw.agentName, 80),
    modelId: positiveInt(raw.modelId),
    workspace: clip(raw.workspace, 500),
    rule,
    enabled: raw.enabled !== false
  }
  const id = clip(raw.id, 80)
  if (id) draft.id = id
  const workspaceId = optionalId(raw.workspaceId)
  if (workspaceId !== undefined) draft.workspaceId = workspaceId
  const error = draftError(draft)
  if (error) throw new Error(error)
  return draft
}

export function draftError(draft: ScheduleDraft): string {
  if (!draft.name.trim()) return '请填写名称'
  if (!draft.prompt.trim()) return '请填写提示词'
  // 智能体留空是允许的：服务端会按管理员默认智能体执行，不必强制用户先选一个。
  if (draft.kind === 'daily') return ''
  const rule = draft.rule
  if (rule.startDate && rule.endDate && rule.startDate > rule.endDate) {
    return '开始日期不能晚于结束日期'
  }
  if (rule.repeat === 'interval' && rule.intervalMinutes < 5) return '间隔至少 5 分钟'
  if (rule.repeat === 'once') {
    const at = new Date(rule.onceAt)
    if (!rule.onceAt || Number.isNaN(at.getTime())) return '请选择执行时间'
    if (at.getTime() <= Date.now()) return '单次任务的执行时间需要晚于现在'
  }
  if (rule.repeat !== 'once' && rule.repeat !== 'interval' && !clock(rule.time)) {
    return '请选择执行时间'
  }
  if ((rule.repeat === 'weekly' || rule.repeat === 'biweekly') && rule.weekdays.length === 0) {
    return '请至少选择一个星期'
  }
  if (rule.repeat === 'monthly' && rule.monthDays.length === 0) return '请至少选择一个日期'
  return ''
}

/** 严格晚于 from 的下一次执行时刻。过了有效期则返回 null。 */
export function computeNextRun(rule: ScheduleRule, from: Date, anchorDate = ''): Date | null {
  if (rule.repeat === 'once') {
    const at = new Date(rule.onceAt)
    if (Number.isNaN(at.getTime()) || at.getTime() <= from.getTime()) return null
    return at
  }
  if (rule.repeat === 'interval') return nextInterval(rule, from)
  const time = clock(rule.time)
  if (!time) return null
  if (rule.repeat === 'monthly') return nextMonthly(rule, from, time)
  if (rule.repeat === 'yearly') return nextYearly(rule, from, time)
  return nextDailyLike(rule, from, time, anchorDate)
}

export function describeRule(rule: ScheduleRule): string {
  if (rule.repeat === 'interval') return intervalLabel(rule.intervalMinutes)
  if (rule.repeat === 'once') {
    return rule.onceAt ? `${formatDateTime(rule.onceAt)} 执行一次` : '单次'
  }
  const time = clock(rule.time) || '09:00'
  if (rule.repeat === 'daily') return `每天 ${time}`
  const days = weekdayPhrase(rule.weekdays)
  if (rule.repeat === 'weekly') return days ? `每周${days} ${time}` : `每周 ${time}`
  if (rule.repeat === 'biweekly') {
    const named = [...rule.weekdays]
      .filter((day) => day >= 1 && day <= 7)
      .sort((a, b) => a - b)
      .map((day) => `周${weekdayShort[day]}`)
      .join('、')
    return named ? `每两周的${named} ${time}` : `每两周 ${time}`
  }
  if (rule.repeat === 'monthly') {
    const dates = [...rule.monthDays].sort((a, b) => a - b).map((day) => `${day} 日`)
    return `每月 ${dates.join('、')} ${time}`
  }
  return `每年 ${rule.month} 月 ${rule.day} 日 ${time}`
}

export function validityLabel(rule: ScheduleRule): string {
  if (rule.repeat === 'once') return ''
  if (rule.startDate && rule.endDate) return `${rule.startDate} 至 ${rule.endDate}`
  if (rule.startDate) return `${rule.startDate} 起`
  if (rule.endDate) return `至 ${rule.endDate}`
  return ''
}

export function intervalLabel(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60
    return hours === 1 ? '每小时' : `每 ${hours} 小时`
  }
  return `每 ${minutes} 分钟`
}

export function runStatusLabel(status: ScheduleRunStatus): string {
  if (status === 'success') return '成功'
  if (status === 'failed') return '失败'
  if (status === 'running') return '运行中'
  return '等待确认'
}

export function failureHint(error: string): string {
  const text = error.trim()
  if (!text) return '打开任务查看这次运行，确认提示词和智能体后再试一次。'
  if (text.includes('未登录') || text.includes('密钥')) return '先登录，再重新运行这条任务。'
  if (text.includes('分组') || text.includes('工作空间') || text.includes('工作目录')) {
    return '编辑任务，选择一个分组后再运行。'
  }
  if (text.includes('模型')) return '编辑任务并选择模型，或先在对话里选定一个模型。'
  if (text.includes('智能体')) return '编辑任务，重新选择一个智能体。'
  if (text.includes('错过') || text.includes('未打开')) {
    return '本地任务只在客户端开着的时候执行，到点前请保持应用打开。'
  }
  if (text.includes('执行中断')) return '上次运行被中断了。可以立即运行再试一次。'
  if (text.includes('手动停止')) return '这次运行被你停止了，可以随时重新运行。'
  return '打开对应对话查看过程，或修改提示词后重新运行。'
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '无'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '无'
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatDuration(ms: number | null): string {
  if (ms == null) return '—'
  if (ms < 1000) return `${ms} 毫秒`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`
}

export function toLocalInput(iso: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function todayYmd(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function nextInterval(rule: ScheduleRule, from: Date): Date | null {
  const step = rule.intervalMinutes * 60 * 1000
  let next = new Date(from.getTime() + step)
  if (rule.startDate) {
    const start = parseYmd(rule.startDate)
    if (start && next < start) {
      next = new Date(
        start.getFullYear(),
        start.getMonth(),
        start.getDate(),
        from.getHours(),
        from.getMinutes(),
        0,
        0
      )
    }
    if (next.getTime() <= from.getTime()) next = new Date(from.getTime() + step)
  }
  if (rule.startDate) {
    const start = parseYmd(rule.startDate)
    if (start && next < start) return null
  }
  return pastEnd(next, rule) ? null : next
}

function nextDailyLike(
  rule: ScheduleRule,
  from: Date,
  time: string,
  anchorDate: string
): Date | null {
  const origin = scanOrigin(from, rule)
  const weekdays = new Set(rule.weekdays)
  const anchor = parseYmd(anchorDate || rule.startDate || todayYmd(from)) || origin
  const anchorMonday = mondayOf(anchor).getTime()
  const weekMs = 7 * 24 * 60 * 60 * 1000
  for (let offset = 0; offset < 366 * 5; offset += 1) {
    const day = addDays(origin, offset)
    const weekday = isoWeekday(day)
    if (rule.repeat === 'weekly' && !weekdays.has(weekday)) continue
    if (rule.repeat === 'biweekly') {
      if (!weekdays.has(weekday)) continue
      const index = Math.round((mondayOf(day).getTime() - anchorMonday) / weekMs)
      if (index < 0 || index % 2 !== 0) continue
    }
    const at = atClock(day, time)
    if (!at || at.getTime() <= from.getTime()) continue
    if (beforeStart(at, rule)) continue
    if (pastEnd(at, rule)) return null
    return at
  }
  return null
}

function nextMonthly(rule: ScheduleRule, from: Date, time: string): Date | null {
  const days = [...rule.monthDays].sort((a, b) => a - b)
  const origin = scanOrigin(from, rule)
  for (let offset = 0; offset < 36; offset += 1) {
    const month = new Date(origin.getFullYear(), origin.getMonth() + offset, 1)
    for (const day of days) {
      const date = new Date(month.getFullYear(), month.getMonth(), day)
      if (date.getMonth() !== month.getMonth()) continue
      const at = atClock(date, time)
      if (!at || at.getTime() <= from.getTime()) continue
      if (beforeStart(at, rule)) continue
      if (pastEnd(at, rule)) return null
      return at
    }
  }
  return null
}

function nextYearly(rule: ScheduleRule, from: Date, time: string): Date | null {
  const origin = scanOrigin(from, rule)
  for (let offset = 0; offset < 8; offset += 1) {
    const year = origin.getFullYear() + offset
    const date = new Date(year, rule.month - 1, rule.day)
    if (date.getMonth() !== rule.month - 1 || date.getDate() !== rule.day) continue
    const at = atClock(date, time)
    if (!at || at.getTime() <= from.getTime()) continue
    if (beforeStart(at, rule)) continue
    if (pastEnd(at, rule)) return null
    return at
  }
  return null
}

function scanOrigin(from: Date, rule: ScheduleRule): Date {
  const day = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  if (!rule.startDate) return day
  const start = parseYmd(rule.startDate)
  return start && start > day ? start : day
}

function beforeStart(date: Date, rule: ScheduleRule): boolean {
  if (!rule.startDate) return false
  const start = parseYmd(rule.startDate)
  return Boolean(start && date < start)
}

function pastEnd(date: Date, rule: ScheduleRule): boolean {
  if (!rule.endDate) return false
  const end = parseYmd(rule.endDate)
  if (!end) return false
  const close = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59, 999)
  return date > close
}

function atClock(day: Date, time: string): Date | null {
  const parsed = clock(time)
  if (!parsed) return null
  const [hour, minute] = parsed.split(':').map((item) => Number(item))
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0)
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

function mondayOf(date: Date): Date {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  day.setDate(day.getDate() - (isoWeekday(day) - 1))
  return day
}

function isoWeekday(date: Date): number {
  const day = date.getDay()
  return day === 0 ? 7 : day
}

function weekdayPhrase(days: number[]): string {
  return [...days]
    .filter((day) => day >= 1 && day <= 7)
    .sort((a, b) => a - b)
    .map((day) => weekdayShort[day])
    .join('、')
}

function parseYmd(value: string): Date | null {
  const text = ymd(value)
  if (!text) return null
  const [year, month, day] = text.split('-').map((item) => Number(item))
  return new Date(year, month - 1, day)
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 工作空间 ID 原样保留：0 表示历史数据，缺省表示未归属。 */
function optionalId(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isInteger(parsed) || parsed < 0) return undefined
  return parsed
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

function ymd(value: unknown): string {
  if (typeof value !== 'string') return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return ''
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return ''
  }
  return `${match[1]}-${match[2]}-${match[3]}`
}

function instant(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString()
}

function isRepeat(value: unknown): value is ScheduleRepeat {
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

function isKind(value: unknown): value is TaskKind {
  return value === 'daily' || value === 'scheduled'
}
