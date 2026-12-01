import { sdkCall } from '@/lib/sdk'
import {
  normalizeTodo,
  todoTitleFromNote,
  tzOffsetMinutes,
  type RepeatRule,
  type TodoItem,
  type TodoPriority,
  type TodoReminderEntry,
  type TodoRef
} from '@shared/todo'

/**
 * 待办接口。和服务端约定：
 * - 响应统一 `{ code, msg, data }`，由 SDK 解包
 * - 列表是 `{ list, total }`，和其它业务接口一致
 * - 时间是 ISO 字符串；重复按本地墙钟算，所以写操作和轮询都带 clientNow + tzOffset
 */

interface ListOptions {
  /** open：未完成；done：已完成。默认全部。 */
  status?: 'open' | 'done'
  workspaceId?: number
}

/** 写操作统一携带的时间口径。 */
export interface ClientClock {
  clientNow: string
  tzOffset: number
}

export function currentClock(now = new Date()): ClientClock {
  return { clientNow: now.toISOString(), tzOffset: tzOffsetMinutes(now) }
}

export interface TodoDraft {
  todoId: string
  note: string
  dueAt: string | null
  remindBefore: number
  repeat: RepeatRule
  priority: TodoPriority
  workspace: string
  refs: TodoRef[]
}

/** 允许局部更新的字段。 */
export interface TodoPatch {
  note?: string
  dueAt?: string | null
  remindBefore?: number
  repeat?: RepeatRule
  priority?: TodoPriority
  refs?: TodoRef[]
  done?: boolean
  sentAt?: string | null
  /** 完成重复待办时服务的下一次与 undo 用；由客户端带过来。 */
  lastDoneAt?: string | null
}

function mapItems(rows: unknown): TodoItem[] {
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object') return []
    const item = normalizeTodo(row as Record<string, unknown>)
    return item ? [item] : []
  })
}

export async function listTodos(options: ListOptions = {}): Promise<TodoItem[]> {
  const rows = await sdkCall((client) => client.todos.list(options))
  return mapItems(rows)
}

export async function fetchTodoCounts(): Promise<{ overdue: number; today: number }> {
  return sdkCall((client) => client.todos.counts())
}

export async function createTodo(draft: TodoDraft, clock = currentClock()): Promise<TodoItem> {
  const body = {
    todoId: draft.todoId,
    // 兼容层：服务端 title 列仍是 NOT NULL，这里用正文首行现算，客户端不再维护标题。
    title: todoTitleFromNote(draft.note).slice(0, 255),
    note: draft.note,
    dueAt: draft.dueAt,
    remindBefore: draft.remindBefore,
    repeat: draft.repeat,
    priority: draft.priority,
    workspace: draft.workspace,
    refs: draft.refs,
    ...clock
  }
  const data = await sdkCall((client) => client.todos.create(body), { method: 'write' })
  const item = normalizeTodo((data || {}) as unknown as Record<string, unknown>)
  if (!item) throw new Error('创建待办返回数据无效')
  return item
}

export async function updateTodo(
  todoId: string,
  patch: TodoPatch,
  clock = currentClock()
): Promise<{ item: TodoItem; completedOccurrence: string | null; timeSource: string }> {
  const payload: Record<string, unknown> = { ...patch }
  // 改正文时同步服务端的兼容 title 列，避免其它端拿到的短标签过期。
  if (typeof patch.note === 'string') payload.title = todoTitleFromNote(patch.note).slice(0, 255)
  const data = await sdkCall((client) => client.todos.update(todoId, { ...payload, ...clock }), {
    method: 'write'
  })
  const item = normalizeTodo((data || {}) as unknown as Record<string, unknown>)
  if (!item) throw new Error('更新待办返回数据无效')
  return {
    item,
    completedOccurrence:
      typeof data?.completedOccurrence === 'string' ? data.completedOccurrence : null,
    timeSource: typeof data?.timeSource === 'string' ? data.timeSource : 'client'
  }
}

export async function deleteTodos(ids: string[]): Promise<void> {
  await sdkCall((client) => client.todos.delete(ids), { method: 'write' })
}

/**
 * 轮询领提醒：服务端按 (todo, occurrence, clientId) 记录，
 * 多端各自领取、各自弹；同端同一轮只返回一次。
 */
export async function claimReminders(
  clientId: string,
  clock = currentClock()
): Promise<{ entries: TodoReminderEntry[]; timeSource: string }> {
  const data = await sdkCall(
    (client) => client.todos.claimReminders({ clientId, ...clock }),
    { method: 'write' }
  )
  const rows = Array.isArray(data?.entries) ? data.entries : []
  const entries: TodoReminderEntry[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const raw = row as unknown as Record<string, unknown>
    const item = normalizeTodo(raw)
    if (!item) continue
    entries.push({
      id: item.id,
      note: item.note,
      dueAt: item.dueAt,
      occurrenceAt: typeof raw.occurrenceAt === 'string' ? raw.occurrenceAt : item.dueAt,
      repeat: item.repeat,
      remindBefore: item.remindBefore,
      priority: item.priority
    })
  }
  return {
    entries,
    timeSource: typeof data?.timeSource === 'string' ? data.timeSource : 'client'
  }
}

/** 通知没弹出来时回滚本设备这一轮的领取，下一拍重试。 */
export async function ackReminders(
  clientId: string,
  entries: TodoReminderEntry[],
  ok: boolean
): Promise<void> {
  await sdkCall(
    (client) =>
      client.todos.ackReminders({
        clientId,
        ok,
        entries: entries.map((entry) => ({
          id: entry.id,
          occurrenceAt: entry.occurrenceAt ?? entry.dueAt ?? ''
        }))
      }),
    { method: 'write' }
  )
}
