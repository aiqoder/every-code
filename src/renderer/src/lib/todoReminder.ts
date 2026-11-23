import { useSessionStore } from '@/stores/sessionStore'
import { useTodoStore } from '@/stores/todoStore'
import type { TodoReminderEntry } from '@shared/todo'

/**
 * 待办提醒轮询。
 *
 * 节拍由主进程 ticker 发 `todo:poll`（窗口被遮挡时渲染层的定时器会被降频，
 * 所以不在渲染层自己 setInterval）。这里只负责：拿本地时间发 claim、
 * 调系统通知、通知失败时回滚这一轮。
 */

let refCount = 0
let wired = false
let polling = false
let lastPollAt = 0
let detach: Array<() => void> = []
const openHandlers = new Set<(id: string) => void>()
/** 同一轮通知连续发送失败的次数，达到 3 次就不再回滚（避免无限重试）。 */
const failures = new Map<string, number>()
let skewNotified = false

const MIN_POLL_GAP_MS = 5000

function entryKey(entry: TodoReminderEntry): string {
  return `${entry.id}@${entry.occurrenceAt || entry.dueAt || ''}`
}

async function pollNow(force = false): Promise<void> {
  const session = useSessionStore()
  const store = useTodoStore()
  if (!session.loggedIn) return
  if (!store.notifyEnabled) return
  if (polling) return
  const now = Date.now()
  if (!force && now - lastPollAt < MIN_POLL_GAP_MS) return
  lastPollAt = now
  polling = true
  try {
    const { entries, timeSource } = await store.claim()
    if (timeSource === 'server' && !skewNotified) {
      skewNotified = true
      // 只提示一次，避免每分钟刷屏。
      console.warn('[todo] 本机时间与服务器偏差超过 1 天，已按服务器时间计算')
    }
    if (entries.length === 0) return
    const result = await window.api?.todo?.notify(entries)
    if (result?.ok) {
      for (const entry of entries) failures.delete(entryKey(entry))
      return
    }
    const retry = entries.filter((entry) => {
      const key = entryKey(entry)
      const count = (failures.get(key) || 0) + 1
      failures.set(key, count)
      return count <= 3
    })
    if (retry.length > 0) await store.ack(retry, false)
  } catch {
    // 断网、服务端未实现或接口报错都静默跳过，下一拍再说。
  } finally {
    polling = false
  }
}

function onFocus(): void {
  void pollNow()
}

function wire(): void {
  if (wired) return
  wired = true
  const offPoll = window.api?.todo?.onPoll(() => {
    void pollNow()
  })
  const offOpen = window.api?.todo?.onOpen((id) => {
    for (const handler of openHandlers) handler(id)
  })
  if (offPoll) detach.push(offPoll)
  if (offOpen) detach.push(offOpen)
  window.addEventListener('focus', onFocus)
  document.addEventListener('visibilitychange', onVisibility)
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') void pollNow()
}

function unwire(): void {
  if (!wired) return
  wired = false
  for (const off of detach) off()
  detach = []
  window.removeEventListener('focus', onFocus)
  document.removeEventListener('visibilitychange', onVisibility)
}

/** 页面挂载时启动；重复调用只累加引用计数。返回停止函数。 */
export function startTodoReminder(onOpen?: (id: string) => void): () => void {
  refCount += 1
  if (onOpen) openHandlers.add(onOpen)
  wire()
  void pollNow(true)
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    if (onOpen) openHandlers.delete(onOpen)
    refCount = Math.max(0, refCount - 1)
    if (refCount === 0) unwire()
  }
}

/** 用户刚改完待办 / 打开面板时，补一拍。 */
export function pollTodoNow(): void {
  void pollNow(true)
}

/** 通知点进来时不在对话页：先存下待打开的 id，进入对话页后再消费。 */
const PENDING_KEY = 'everycode.todo.pendingOpen'

export function setPendingTodoOpen(id: string): void {
  if (!id) return
  try {
    sessionStorage.setItem(PENDING_KEY, id)
  } catch {
    // 存不进去就退化成只聚焦窗口。
  }
}

export function takePendingTodoOpen(): string {
  try {
    const id = sessionStorage.getItem(PENDING_KEY) || ''
    if (id) sessionStorage.removeItem(PENDING_KEY)
    return id
  } catch {
    return ''
  }
}
