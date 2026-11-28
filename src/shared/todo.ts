/**
 * 待办：类型、重复规则、分组与提醒计算的共享实现。
 *
 * 渲染层、主进程、测试都从这里取同一套口径：
 * - 重复按本地墙钟时间推进（nextOccurrence 只认 Date 的本地字段）
 * - 到期分组、提醒时刻、去处理文本都在这里算，界面不做二次推导
 * - 时间一律 ISO 字符串收发，落库为 UTC；展示按本地时区
 */

/** 提醒轮询间隔：固定 60 秒，不做用户设置。 */
export const TODO_POLL_MS = 60_000
/** 默认提前 30 分钟提醒。 */
export const TODO_DEFAULT_REMIND = 30
/** 客户端时间与服务器时间允许的最大偏差：1 天。 */
export const TODO_MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000
/** 已完成的不重复待办在服务端保留 90 天。 */
export const TODO_DONE_KEEP_DAYS = 90

export type RepeatType = 'none' | 'daily' | 'workday' | 'weekly' | 'monthly'
export type TodoPriority = 'low' | 'normal' | 'high'

export interface RepeatRule {
  type: RepeatType
  /** 1=周一 … 7=周日，type='weekly' 时用。 */
  weekdays: number[]
  /** 1..31，type='monthly' 时用。 */
  monthDay: number | null
}

export interface TodoRef {
  rel: string
  line?: number
}

export interface TodoItem {
  id: string
  /** 正文即内容本身（Markdown）；列表与通知的短标签由正文首行现算。 */
  note: string
  /** 重复待办恒为 false。 */
  done: boolean
  doneAt: string | null
  /** 本次（下一次）到期时刻；null 表示无截止。 */
  dueAt: string | null
  /** 分钟；-1 表示不提醒。 */
  remindBefore: number
  repeat: RepeatRule
  lastDoneAt: string | null
  priority: TodoPriority
  workspace: string
  refs: TodoRef[]
  sentAt: string | null
  createdAt: string
  updatedAt: string
}

/** 服务端 claim 回来的待提醒条目。 */
export interface TodoReminderEntry {
  id: string
  note: string
  dueAt: string | null
  occurrenceAt: string | null
  repeat: RepeatRule
  remindBefore: number
  priority: TodoPriority
}

export type TodoGroupKey =
  'overdue' | 'today' | 'tomorrow' | 'week' | 'later' | 'noDue' | 'completed'

export interface TodoGroup {
  key: TodoGroupKey
  label: string
  items: TodoItem[]
}

export const EMPTY_REPEAT: RepeatRule = { type: 'none', weekdays: [], monthDay: null }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** 本地时区相对 UTC 的分钟偏移（东八区 = 480）。 */
export function tzOffsetMinutes(date = new Date()): number {
  return -date.getTimezoneOffset()
}

export function newTodoId(): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `todo_${Date.now().toString(36)}_${rand}`
}

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function dayDiff(from: Date, to: Date): number {
  const a = startOfDay(from).getTime()
  const b = startOfDay(to).getTime()
  return Math.round((b - a) / DAY)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function timeLabel(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function weekdayLabel(index: number): string {
  return ['一', '二', '三', '四', '五', '六', '日'][index - 1] || ''
}

/** 1=周一 … 7=周日；Date#getDay 的 0 是周日。 */
function isoWeekday(date: Date): number {
  return date.getDay() === 0 ? 7 : date.getDay()
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date.getTime())
  next.setDate(next.getDate() + days)
  return next
}

/** 加一个月，日期按当月最后一天收敛（31 号遇小月取月末）。 */
function addMonthsClamped(date: Date, months: number): Date {
  const year = date.getFullYear()
  const month = date.getMonth() + months
  const day = date.getDate()
  const target = new Date(year, month, 1, date.getHours(), date.getMinutes(), 0, 0)
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  target.setDate(Math.min(day, lastDay))
  return target
}

/** 按规则往前走一步（不改时刻）。 */
function stepOnce(rule: RepeatRule, from: Date): Date {
  switch (rule.type) {
    case 'daily':
      return addDays(from, 1)
    case 'workday': {
      let next = addDays(from, 1)
      while (isoWeekday(next) > 5) next = addDays(next, 1)
      return next
    }
    case 'weekly': {
      const days = rule.weekdays.length > 0 ? rule.weekdays : [isoWeekday(from)]
      let next = addDays(from, 1)
      for (let guard = 0; guard < 8; guard += 1) {
        if (days.includes(isoWeekday(next))) return next
        next = addDays(next, 1)
      }
      return next
    }
    case 'monthly':
      return addMonthsClamped(from, 1)
    default:
      return from
  }
}

/**
 * 下一次到期时刻：从当前到期时刻往后至少走一轮，取第一个晚于 after 的时间。
 * 错过多个周期只跳到最近的一个未来时间，不补历史轮次。
 */
export function nextOccurrence(rule: RepeatRule, from: Date, after: Date): Date {
  if (rule.type === 'none') return from
  let candidate = stepOnce(rule, from)
  for (let guard = 0; guard < 5000 && candidate.getTime() <= after.getTime(); guard += 1) {
    candidate = stepOnce(rule, candidate)
  }
  return candidate
}

/** 重复规则的展示文案。 */
export function repeatLabel(rule: RepeatRule): string {
  switch (rule.type) {
    case 'daily':
      return '每天'
    case 'workday':
      return '工作日'
    case 'weekly': {
      if (rule.weekdays.length === 0) return '每周'
      if (rule.weekdays.length === 7) return '每天'
      return `每${rule.weekdays.map((day) => `周${weekdayLabel(day)}`).join('、')}`
    }
    case 'monthly':
      return rule.monthDay ? `每月 ${rule.monthDay} 日` : '每月'
    default:
      return '不重复'
  }
}

export function isRepeat(item: TodoItem): boolean {
  return item.repeat.type !== 'none'
}

/** 提醒时刻：dueAt 减去提前量；不提醒或没有截止返回 null。 */
export function remindAtOf(item: TodoItem): Date | null {
  if (item.remindBefore < 0) return null
  const due = toDate(item.dueAt)
  if (!due) return null
  return new Date(due.getTime() - item.remindBefore * MINUTE)
}

export function isOverdue(item: TodoItem, now = new Date()): boolean {
  if (item.done) return false
  const due = toDate(item.dueAt)
  return !!due && due.getTime() < now.getTime()
}

/** 到期文案：今天 18:00 / 明天 09:00 / 11月25日 10:00 / 逾期 2 天。 */
export function formatDue(dueAt: string | null, now = new Date()): string {
  const due = toDate(dueAt)
  if (!due) return '无截止'
  const diff = dayDiff(now, due)
  if (due.getTime() < now.getTime()) {
    const gap = now.getTime() - due.getTime()
    if (gap >= DAY) return `逾期 ${Math.floor(gap / DAY)} 天`
    if (gap >= HOUR) return `逾期 ${Math.floor(gap / HOUR)} 小时`
    return `逾期 ${Math.max(1, Math.floor(gap / MINUTE))} 分钟`
  }
  if (diff === 0) return `今天 ${timeLabel(due)}`
  if (diff === 1) return `明天 ${timeLabel(due)}`
  if (diff === 2) return `后天 ${timeLabel(due)}`
  if (diff > 2 && diff <= 7) return `周${weekdayLabel(isoWeekday(due))} ${timeLabel(due)}`
  if (due.getFullYear() === now.getFullYear()) {
    return `${due.getMonth() + 1}月${due.getDate()}日 ${timeLabel(due)}`
  }
  return `${due.getFullYear()}年${due.getMonth() + 1}月${due.getDate()}日`
}

/** 绝对时间（悬停提示、通知正文用）。 */
export function formatDueAbsolute(dueAt: string | null): string {
  const due = toDate(dueAt)
  if (!due) return '无截止'
  return (
    `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())} ` + `${timeLabel(due)}`
  )
}

/**
 * 截止时间的输入框值：`<input type="datetime-local">` 只认本地墙钟时间，
 * 而落库是 UTC 的 ISO，中间这层换算放这里，界面和测试都走同一套口径。
 */
export function toTodoLocalInput(dueAt: string | null): string {
  const due = toDate(dueAt)
  if (!due) return ''
  return (
    `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}` +
    `T${pad(due.getHours())}:${pad(due.getMinutes())}`
  )
}

/** 输入框里的本地墙钟时间 → ISO；空值、格式不对、以及 2 月 30 日这种非法日期都返回 null。 */
export function fromTodoLocalInput(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6] ?? 0)
  const date = new Date(year, month - 1, day, hour, minute, second, 0)
  // Date 会把 2 月 30 日顺延成 3 月 2 日，回读校验一次再收下。
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null
  }
  return date.toISOString()
}

function compareDue(a: TodoItem, b: TodoItem): number {
  const left = toDate(a.dueAt)
  const right = toDate(b.dueAt)
  if (left && right) return left.getTime() - right.getTime()
  if (left) return -1
  if (right) return 1
  return a.createdAt.localeCompare(b.createdAt)
}

/** 分组：逾期 / 今天 / 明天 / 本周 / 以后 / 无截止 / 已完成。 */
export function groupTodos(items: TodoItem[], now = new Date()): TodoGroup[] {
  const buckets: Record<TodoGroupKey, TodoItem[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    week: [],
    later: [],
    noDue: [],
    completed: []
  }
  for (const item of items) {
    if (item.done) {
      buckets.completed.push(item)
      continue
    }
    const due = toDate(item.dueAt)
    if (!due) {
      buckets.noDue.push(item)
      continue
    }
    if (due.getTime() < now.getTime()) {
      buckets.overdue.push(item)
      continue
    }
    const diff = dayDiff(now, due)
    if (diff === 0) buckets.today.push(item)
    else if (diff === 1) buckets.tomorrow.push(item)
    else if (diff <= 7) buckets.week.push(item)
    else buckets.later.push(item)
  }
  for (const key of Object.keys(buckets) as TodoGroupKey[]) {
    buckets[key].sort(compareDue)
  }
  buckets.completed.sort((a, b) => {
    const left = toDate(a.doneAt)
    const right = toDate(b.doneAt)
    return (right?.getTime() || 0) - (left?.getTime() || 0)
  })
  return [
    { key: 'overdue', label: '逾期', items: buckets.overdue },
    { key: 'today', label: '今天', items: buckets.today },
    { key: 'tomorrow', label: '明天', items: buckets.tomorrow },
    { key: 'week', label: '本周', items: buckets.week },
    { key: 'later', label: '以后', items: buckets.later },
    { key: 'noDue', label: '无截止', items: buckets.noDue },
    { key: 'completed', label: '已完成', items: buckets.completed }
  ]
}

/** 角标计数：逾期与今日到期的未完成条目。 */
export function countTodos(
  items: TodoItem[],
  now = new Date()
): { overdue: number; today: number } {
  let overdue = 0
  let today = 0
  for (const item of items) {
    if (item.done) continue
    const due = toDate(item.dueAt)
    if (!due) continue
    if (due.getTime() < now.getTime()) overdue += 1
    else if (dayDiff(now, due) === 0) today += 1
  }
  return { overdue, today }
}

/**
 * 由正文首行现算短标签：去掉 Markdown 记号，截断到 60 字。
 * 待办没有独立标题字段，列表行、通知、服务端兼容字段都用它。
 */
export function todoTitleFromNote(note: string): string {
  for (const raw of note.split('\n')) {
    let line = raw.trim()
    if (!line) continue
    line = line
      .replace(/^#{1,6}\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/[*_`>~]/g, '')
      .trim()
    if (line) return [...line].slice(0, 60).join('')
  }
  return '未命名待办'
}

/** 去处理时贴进输入框的文本：正文原样在前，元信息在后，不重复内容。 */
export function todoPrompt(item: TodoItem, now = new Date()): string {
  const meta: string[] = []
  if (item.dueAt) {
    meta.push(`截止：${formatDueAbsolute(item.dueAt)}（${formatDue(item.dueAt, now)}）`)
  }
  if (isRepeat(item)) meta.push(`重复：${repeatLabel(item.repeat)}`)
  if (item.refs.length > 0) {
    const refs = item.refs.map((ref) => (ref.line ? `${ref.rel}:${ref.line}` : ref.rel))
    meta.push(`关联：${refs.join('、')}`)
  }
  const body = item.note.trim()
  const lines = body ? [body] : []
  if (meta.length > 0) {
    if (lines.length > 0) lines.push('')
    lines.push(...meta)
  }
  lines.push('', '请帮我完成这件事。先给方案和改动点，我确认后再改代码。')
  return lines.join('\n')
}

function normalizeRepeat(raw: unknown): RepeatRule {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_REPEAT, weekdays: [] }
  const row = raw as Record<string, unknown>
  const type = row.type
  const allowed: RepeatType[] = ['none', 'daily', 'workday', 'weekly', 'monthly']
  const repeatType = allowed.includes(type as RepeatType) ? (type as RepeatType) : 'none'
  const weekdays = Array.isArray(row.weekdays)
    ? row.weekdays
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value >= 1 && value <= 7)
    : []
  const monthRaw = Number(row.monthDay)
  const monthDay = Number.isInteger(monthRaw) && monthRaw >= 1 && monthRaw <= 31 ? monthRaw : null
  return { type: repeatType, weekdays, monthDay }
}

function normalizePriority(value: unknown): TodoPriority {
  return value === 'low' || value === 'high' ? value : 'normal'
}

function normalizeRefs(raw: unknown): TodoRef[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    const rel = typeof row.rel === 'string' ? row.rel : ''
    if (!rel) return []
    const line = Number(row.line)
    return [{ rel, line: Number.isInteger(line) && line > 0 ? line : undefined }]
  })
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/**
 * 服务端 VO → TodoItem。兼容 camelCase 与 snake_case，
 * 脏字段按默认值收敛，不允许一条坏数据把整个列表打挂。
 */
export function normalizeTodo(raw: Record<string, unknown>): TodoItem | null {
  const id = text(raw.id ?? raw.todoId ?? raw.todo_id)
  if (!id) return null
  const mindRaw = Number(raw.remindBefore ?? raw.remind_before)
  const remindBefore = Number.isFinite(mindRaw) ? Math.max(-1, Math.trunc(mindRaw)) : 30
  return {
    id,
    // 老数据的 title 作为无正文时的兜底，新数据只认 note。
    note: text(raw.note) || text(raw.title),
    done: raw.done === true || raw.done === 1,
    doneAt: isoOrNull(raw.doneAt ?? raw.done_at),
    dueAt: isoOrNull(raw.dueAt ?? raw.due_at),
    remindBefore,
    repeat: normalizeRepeat(
      raw.repeat ?? {
        type:
          raw.repeat_type === 1
            ? 'daily'
            : raw.repeat_type === 2
              ? 'workday'
              : raw.repeat_type === 3
                ? 'weekly'
                : raw.repeat_type === 4
                  ? 'monthly'
                  : 'none',
        weekdays: raw.repeat_weekdays,
        monthDay: raw.repeat_month_day
      }
    ),
    lastDoneAt: isoOrNull(raw.lastDoneAt ?? raw.last_done_at),
    priority: normalizePriority(raw.priority),
    workspace: text(raw.workspace),
    refs: normalizeRefs(raw.refs),
    sentAt: isoOrNull(raw.sentAt ?? raw.sent_at),
    createdAt: text(raw.createdAt ?? raw.created_at),
    updatedAt: text(raw.updatedAt ?? raw.updated_at)
  }
}

/** 本地时间相对服务器时间的偏差是否超出可接受范围（1 天）。 */
export function isClockSkewTooLarge(clientNow: Date, serverNow: Date): boolean {
  return Math.abs(clientNow.getTime() - serverNow.getTime()) > TODO_MAX_CLOCK_SKEW_MS
}
