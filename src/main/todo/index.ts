import { app, BrowserWindow, Notification, ipcMain } from 'electron'
import {
  TODO_POLL_MS,
  formatDueAbsolute,
  todoTitleFromNote,
  type TodoReminderEntry
} from '../../shared/todo'

/**
 * 待办提醒的主进程侧：
 * - 60 秒节拍（渲染层的定时器在窗口被遮挡时会被 macOS 降频，节拍必须放这里）
 * - 系统通知与点击回传
 * - Dock 角标
 *
 * 主进程不持有登录态：HTTP 请求由渲染层发，这里只负责「该查了」和「弹出来」。
 */

let ticker: ReturnType<typeof setTimeout> | null = null
let stopping = false

function broadcast(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(channel, ...args)
  }
}

function startTicker(): void {
  if (ticker) return
  stopping = false
  // 首拍 0–800ms 抖动，避免多台设备同一秒打服务端。
  const jitter = Math.floor(Math.random() * 800)
  const tick = (): void => {
    if (stopping) return
    broadcast('todo:poll')
    ticker = setTimeout(tick, TODO_POLL_MS)
  }
  ticker = setTimeout(tick, jitter)
}

function stopTicker(): void {
  stopping = true
  if (ticker) clearTimeout(ticker)
  ticker = null
}

function revealWindow(): BrowserWindow | null {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return null
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
  return win
}

interface NotifyResult {
  ok: boolean
  reason?: string
}

function normalizeEntries(raw: unknown): TodoReminderEntry[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((row) => {
    if (!row || typeof row !== 'object') return []
    const item = row as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id : ''
    if (!id) return []
    const dueAt = typeof item.dueAt === 'string' ? item.dueAt : null
    const occurrenceAt = typeof item.occurrenceAt === 'string' ? item.occurrenceAt : dueAt
    return [
      {
        id,
        note:
          typeof item.note === 'string'
            ? item.note
            : typeof item.title === 'string'
              ? item.title
              : '',
        dueAt,
        occurrenceAt,
        repeat:
          item.repeat && typeof item.repeat === 'object'
            ? (item.repeat as TodoReminderEntry['repeat'])
            : { type: 'none', weekdays: [], monthDay: null },
        remindBefore: Number(item.remindBefore) || 0,
        priority: item.priority === 'low' || item.priority === 'high' ? item.priority : 'normal'
      }
    ]
  })
}

function showNotification(entries: TodoReminderEntry[]): NotifyResult {
  if (entries.length === 0) return { ok: true }
  if (!Notification.isSupported()) return { ok: false, reason: 'unsupported' }
  try {
    const first = entries[0]
    const firstLead = todoTitleFromNote(first.note)
    const title =
      entries.length === 1 ? `待办提醒 · ${firstLead}` : `待办提醒 · ${entries.length} 条即将到期`
    const body =
      entries.length === 1
        ? `截止：${formatDueAbsolute(first.dueAt)}`
        : entries
            .slice(0, 3)
            .map((entry) => todoTitleFromNote(entry.note))
            .join('、') + (entries.length > 3 ? ` 等 ${entries.length} 条` : '')
    const notification = new Notification({ title, body, silent: false })
    notification.on('click', () => {
      const win = revealWindow()
      win?.webContents.send('todo:open', first.id)
    })
    notification.show()
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

function setBadge(count: unknown): void {
  const value = Number(count)
  const safe = Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 9999) : 0
  if (process.platform !== 'darwin') return
  app.dock?.setBadge(safe > 0 ? String(safe) : '')
}

export function registerTodo(): void {
  ipcMain.handle('todo:notify', (_event, raw: unknown): NotifyResult =>
    showNotification(normalizeEntries(raw))
  )
  ipcMain.on('todo:badge', (_event, count: unknown) => setBadge(count))
  ipcMain.on('todo:open-request', () => {
    revealWindow()
  })

  // 应用恢复前台时补一拍：设置页/其它页面也能被提醒拉回待办。
  app.on('browser-window-focus', () => broadcast('todo:poll'))

  startTicker()
  app.on('before-quit', stopTicker)
}
