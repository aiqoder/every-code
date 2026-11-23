import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  ackReminders,
  claimReminders,
  createTodo,
  currentClock,
  deleteTodos,
  fetchTodoCounts,
  listTodos,
  updateTodo,
  type TodoDraft,
  type TodoPatch
} from '@/api/todos'
import { useSessionStore } from './sessionStore'
import {
  countTodos,
  groupTodos,
  isRepeat,
  newTodoId,
  todoPrompt,
  type TodoItem
} from '@shared/todo'

/**
 * 待办 store：服务端为准，本地只做展示与乐观更新。
 * 提醒轮询在 lib/todoReminder 里，不放这里，避免 store 承担定时器。
 */
export const useTodoStore = defineStore('todo', () => {
  const items = ref<TodoItem[]>([])
  const loading = ref(false)
  const syncing = ref(false)
  const error = ref('')
  const offline = ref(false)
  const loadedOnce = ref(false)
  const remoteCounts = ref<{ overdue: number; today: number } | null>(null)
  const notifyEnabled = ref(localStorage.getItem('everycode.todo.notify') !== 'off')
  let inflightLoad: Promise<void> | null = null

  const groups = computed(() => groupTodos(items.value))
  const counts = computed(() =>
    loadedOnce.value ? countTodos(items.value) : (remoteCounts.value ?? { overdue: 0, today: 0 })
  )
  const badgeCount = computed(() => counts.value.overdue + counts.value.today)
  const openCount = computed(() => items.value.filter((item) => !item.done).length)

  function storageKey(): string {
    const session = useSessionStore()
    const user = session.user?.id ?? 'guest'
    return `everycode.todo.snapshot.${user}`
  }

  function readSnapshot(): TodoItem[] {
    try {
      const raw = localStorage.getItem(storageKey())
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed as TodoItem[]
    } catch {
      return []
    }
  }

  function writeSnapshot(): void {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(items.value.slice(0, 300)))
    } catch {
      // 快照只是离线兜底，写不进去不影响主流程。
    }
  }

  function sortItems(): void {
    items.value.sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1
      const left = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER
      const right = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER
      return left - right
    })
  }

  function replaceItem(item: TodoItem): void {
    const index = items.value.findIndex((row) => row.id === item.id)
    if (index >= 0) items.value[index] = item
    else items.value.push(item)
    sortItems()
  }

  async function load(force = false): Promise<void> {
    const session = useSessionStore()
    if (!session.loggedIn) {
      items.value = []
      loadedOnce.value = false
      remoteCounts.value = null
      return
    }
    if (inflightLoad && !force) return inflightLoad
    if (!loadedOnce.value) {
      const snapshot = readSnapshot()
      if (snapshot.length > 0) items.value = snapshot
    }
    loading.value = !loadedOnce.value
    inflightLoad = (async () => {
      try {
        const list = await listTodos()
        items.value = list
        loadedOnce.value = true
        offline.value = false
        error.value = ''
        writeSnapshot()
        void refreshCounts()
      } catch (err) {
        offline.value = true
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        loading.value = false
        inflightLoad = null
      }
    })()
    return inflightLoad
  }

  async function refreshCounts(): Promise<void> {
    const session = useSessionStore()
    if (!session.loggedIn) return
    try {
      remoteCounts.value = await fetchTodoCounts()
    } catch {
      // 计数失败不提示：列表里的本地计数仍可用。
    }
  }

  function buildDraft(input: {
    note: string
    dueAt?: string | null
    remindBefore?: number
    repeat?: TodoItem['repeat']
    priority?: TodoItem['priority']
    workspace?: string
    refs?: TodoItem['refs']
  }): TodoDraft {
    return {
      todoId: newTodoId(),
      note: input.note,
      dueAt: input.dueAt ?? null,
      remindBefore: input.remindBefore ?? 30,
      repeat: input.repeat ?? { type: 'none', weekdays: [], monthDay: null },
      priority: input.priority ?? 'normal',
      workspace: input.workspace ?? '',
      refs: input.refs ?? []
    }
  }

  async function create(input: {
    note: string
    dueAt?: string | null
    remindBefore?: number
    repeat?: TodoItem['repeat']
    priority?: TodoItem['priority']
    workspace?: string
    refs?: TodoItem['refs']
  }): Promise<TodoItem> {
    const draft = buildDraft(input)
    if (!draft.note.trim()) throw new Error('内容不能为空')
    const item = await createTodo(draft)
    replaceItem(item)
    writeSnapshot()
    void refreshCounts()
    return item
  }

  /**
   * 局部更新：先乐观改本地，失败回滚。
   * 详情面板 300ms 防抖调用它，快速输入不会每键一次请求。
   */
  async function patch(
    id: string,
    next: TodoPatch,
    options?: { silent?: boolean }
  ): Promise<TodoItem> {
    const index = items.value.findIndex((row) => row.id === id)
    if (index < 0) throw new Error('待办不存在')
    const before = items.value[index]
    const optimistic: TodoItem = { ...before }
    if (next.note !== undefined) optimistic.note = next.note
    if (next.dueAt !== undefined) optimistic.dueAt = next.dueAt
    if (next.remindBefore !== undefined) optimistic.remindBefore = next.remindBefore
    if (next.repeat !== undefined) optimistic.repeat = next.repeat
    if (next.priority !== undefined) optimistic.priority = next.priority
    if (next.refs !== undefined) optimistic.refs = next.refs
    if (next.done !== undefined) optimistic.done = next.done
    if (next.sentAt !== undefined) optimistic.sentAt = next.sentAt
    if (next.lastDoneAt !== undefined) optimistic.lastDoneAt = next.lastDoneAt
    items.value[index] = optimistic
    syncing.value = true
    try {
      const { item } = await updateTodo(id, next)
      replaceItem(item)
      writeSnapshot()
      if (!options?.silent) void refreshCounts()
      return item
    } catch (err) {
      items.value[index] = before
      if (!options?.silent) throw err
      return before
    } finally {
      syncing.value = false
    }
  }

  /** 勾选完成；返回完成后的条目（重复待办是新的一轮），供调用方做 undo。 */
  async function toggleDone(item: TodoItem): Promise<TodoItem> {
    const next = await patch(item.id, { done: !item.done })
    return next
  }

  /** undo：把重复待办的完成回滚到上一轮。 */
  async function undoComplete(id: string, previousDueAt: string | null): Promise<void> {
    await patch(id, { done: false, dueAt: previousDueAt, lastDoneAt: null })
  }

  async function remove(ids: string[]): Promise<void> {
    const before = items.value.filter((item) => ids.includes(item.id))
    items.value = items.value.filter((item) => !ids.includes(item.id))
    try {
      await deleteTodos(ids)
      writeSnapshot()
      void refreshCounts()
    } catch (err) {
      items.value = [...before, ...items.value]
      sortItems()
      throw err
    }
  }

  async function markSent(item: TodoItem): Promise<void> {
    try {
      await patch(item.id, { sentAt: new Date().toISOString() }, { silent: true })
    } catch {
      // 已发送标记失败不影响「去处理」本身。
    }
  }

  /** 供提醒轮询调用：领取本设备这一轮的新提醒。 */
  async function claim(): Promise<{
    entries: Awaited<ReturnType<typeof claimReminders>>['entries']
    timeSource: string
  }> {
    const session = useSessionStore()
    return claimReminders(session.clientId)
  }

  async function ack(
    entries: Awaited<ReturnType<typeof claimReminders>>['entries'],
    ok: boolean
  ): Promise<void> {
    const session = useSessionStore()
    await ackReminders(session.clientId, entries, ok)
  }

  function setNotifyEnabled(value: boolean): void {
    notifyEnabled.value = value
    localStorage.setItem('everycode.todo.notify', value ? 'on' : 'off')
  }

  function setRemoteCounts(value: { overdue: number; today: number } | null): void {
    remoteCounts.value = value
  }

  return {
    items,
    loading,
    syncing,
    error,
    offline,
    loadedOnce,
    groups,
    counts,
    badgeCount,
    openCount,
    notifyEnabled,
    currentClock,
    load,
    refreshCounts,
    create,
    patch,
    toggleDone,
    undoComplete,
    remove,
    markSent,
    claim,
    ack,
    setNotifyEnabled,
    setRemoteCounts,
    promptOf: (item: TodoItem) => todoPrompt(item),
    isRepeat
  }
})
