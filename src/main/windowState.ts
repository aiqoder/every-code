import { app, screen, type BrowserWindow, type Rectangle } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

/**
 * 记住窗口位置和最大化状态，下次启动沿用它。
 *
 * 开发时 `npm run dev` 不再 watch 主进程（见 package.json 的 `dev:watch`），主进程
 * 改动要靠自己重启查看。重启是用户主动做的，窗口照常显示并聚焦，所以这里只存位置，
 * 不再需要「上次开着没有 / 是不是在后台」这类判断。
 */
export interface WindowState {
  bounds?: Rectangle
  maximized?: boolean
}

const fileName = 'window-state.json'

function stateFile(): string {
  return join(app.getPath('userData'), fileName)
}

export function readWindowState(): WindowState {
  let parsed: WindowState
  try {
    parsed = JSON.parse(readFileSync(stateFile(), 'utf8')) as WindowState
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object') return {}
  const state: WindowState = {}
  if (isUsableBounds(parsed.bounds)) state.bounds = parsed.bounds
  if (parsed.maximized === true) state.maximized = true
  return state
}

/** 改动窗口时自动写回位置和最大化状态。 */
export function trackWindowState(win: BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | undefined

  const write = (): void => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (win.isDestroyed()) return
    const state: WindowState = {
      bounds: win.getNormalBounds(),
      maximized: win.isMaximized()
    }
    try {
      mkdirSync(app.getPath('userData'), { recursive: true })
      writeFileSync(stateFile(), JSON.stringify(state), 'utf8')
    } catch {
      // 记不下来不影响使用，下次按默认位置打开。
    }
  }

  const schedule = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(write, 300)
  }

  win.on('resize', schedule)
  win.on('move', schedule)
  win.on('maximize', schedule)
  win.on('unmaximize', schedule)
  win.on('close', write)
}

/** 保存的位置是否还落在某块屏幕上，避免外接屏拔掉后窗口跑到看不见的地方。 */
function isUsableBounds(bounds: unknown): bounds is Rectangle {
  if (!bounds || typeof bounds !== 'object') return false
  const rect = bounds as Partial<Rectangle>
  if (
    typeof rect.x !== 'number' ||
    typeof rect.y !== 'number' ||
    typeof rect.width !== 'number' ||
    typeof rect.height !== 'number'
  ) {
    return false
  }
  if (rect.width < 600 || rect.height < 400) return false
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea
    const overlapX =
      Math.min(rect.x! + rect.width!, area.x + area.width) - Math.max(rect.x!, area.x)
    const overlapY =
      Math.min(rect.y! + rect.height!, area.y + area.height) - Math.max(rect.y!, area.y)
    return overlapX >= 160 && overlapY >= 120
  })
}
