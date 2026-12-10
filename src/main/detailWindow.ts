import { BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { DetailWindowChannel, type DetailWindowOpenRequest } from '../shared/detailWindow'
import { guardAppShellNavigation } from './browser/shellGuard'
import { notifyDetailWindowClosed, notifyDetailWindowOpened } from './browser/hostHooks'

/**
 * 详情面板的「独立窗口」。
 *
 * 停靠态占满主窗口整窗右侧（含顶栏高度）的一张浮动面板；点右上角的弹出按钮后，这个窗口承载同一套
 * 面板 UI（浏览器 / 文件夹 / 终端），像微信电脑版把文章提到右侧独立窗口。
 * 独立窗口固定居中到当前显示器工作区，宽度至少 820，不贴主窗口右侧。
 */

let mainWindow: BrowserWindow | null = null
let detailWindow: BrowserWindow | null = null
let activeConversationId: number | null = null
let registered = false

const MIN_POPUP_WIDTH = 820
const MAX_POPUP_WIDTH = 1200

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** 把窗口收回工作区；尺寸超过工作区时先缩到工作区，再居中。 */
export function fitWindowToWorkArea(win: BrowserWindow): void {
  const bounds = win.getBounds()
  const work = screen.getDisplayMatching(bounds).workArea
  const width = Math.min(bounds.width, work.width)
  const height = Math.min(bounds.height, work.height)
  const next = { ...bounds, width, height }
  if (width !== bounds.width || height !== bounds.height) {
    next.x = Math.round(work.x + (work.width - width) / 2)
    next.y = Math.round(work.y + (work.height - height) / 2)
  } else if (
    bounds.x < work.x ||
    bounds.y < work.y ||
    bounds.x + width > work.x + work.width ||
    bounds.y + height > work.y + work.height
  ) {
    next.x = clamp(bounds.x, work.x, work.x + work.width - width)
    next.y = clamp(bounds.y, work.y, work.y + work.height - height)
  }
  if (
    next.x !== bounds.x ||
    next.y !== bounds.y ||
    next.width !== bounds.width ||
    next.height !== bounds.height
  ) {
    win.setBounds(next)
  }
}

function popupUrl(
  request: DetailWindowOpenRequest,
  width: number
): { url?: string; file?: string; hash?: string } {
  const params = new URLSearchParams({
    dir: request.dir,
    width: String(Math.round(width))
  })
  if (request.workspaceId) params.set('workspaceId', String(request.workspaceId))
  if (request.conversationId) params.set('conversation', String(request.conversationId))
  const query = params.toString()
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && devUrl) {
    return { url: `${devUrl.replace(/\/$/, '')}/#/detail-popout?${query}` }
  }
  return {
    file: join(__dirname, '../renderer/index.html'),
    hash: `/detail-popout?${query}`
  }
}

/** 当前独立窗口（没弹出时为 null），浏览器标签要挂在它上面才看得见。 */
export function detailPanelWindow(): BrowserWindow | null {
  return detailWindow && !detailWindow.isDestroyed() ? detailWindow : null
}

function openDetailWindow(request: DetailWindowOpenRequest): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  if (detailWindow && !detailWindow.isDestroyed()) {
    detailWindow.show()
    detailWindow.focus()
    return true
  }

  fitWindowToWorkArea(mainWindow)
  const mainBounds = mainWindow.getBounds()
  const work = screen.getDisplayMatching(mainBounds).workArea
  const popupWidth = clamp(
    Math.round(request.width || MIN_POPUP_WIDTH),
    MIN_POPUP_WIDTH,
    Math.min(MAX_POPUP_WIDTH, work.width)
  )
  const height = clamp(mainBounds.height, 420, work.height)
  // 独立窗口直接居中到当前显示器工作区，不再贴主窗口右侧。
  const x = clamp(
    Math.round(work.x + (work.width - popupWidth) / 2),
    work.x,
    work.x + work.width - popupWidth
  )
  const y = clamp(
    Math.round(work.y + (work.height - height) / 2),
    work.y,
    work.y + work.height - height
  )

  detailWindow = new BrowserWindow({
    x,
    y,
    width: popupWidth,
    height,
    minWidth: MIN_POPUP_WIDTH,
    minHeight: 420,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0d1117',
    hasShadow: true,
    roundedCorners: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webSecurity: false
    }
  })

  const target = popupUrl(request, popupWidth)
  // 独立窗口同样是 CDP 的 page target：AI 打开网页时也不能让它把这块面板导航走。
  guardAppShellNavigation(detailWindow.webContents)
  if (target.url) detailWindow.loadURL(target.url)
  else if (target.file) detailWindow.loadFile(target.file, { hash: target.hash })

  detailWindow.once('ready-to-show', () => {
    detailWindow?.show()
    detailWindow?.focus()
    // 面板搬过来了：把主窗口上的浏览器页面一起挪到新窗口，否则它们还在原地、谁也看不见。
    if (mainWindow && detailWindow) notifyDetailWindowOpened(mainWindow, detailWindow)
  })

  // 必须赶在窗口真正销毁前把浏览器页面搬回主窗口：'closed' 触发时 webContents
  // 已经销毁，按 owner 清理标签的钩子会先把它们 dispose 掉，主窗口再按 URL 重建，
  // 同 URL 的标签就换成新 id、激活态和顺序跟着串位。
  detailWindow.on('close', () => {
    if (detailWindow && mainWindow && !mainWindow.isDestroyed()) {
      notifyDetailWindowClosed(detailWindow, mainWindow)
    }
  })

  detailWindow.on('closed', () => {
    const closing = detailWindow
    detailWindow = null
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (closing) notifyDetailWindowClosed(closing, mainWindow)
      mainWindow.webContents.send(DetailWindowChannel.closed, { dir: request.dir })
    }
  })

  return true
}

/** 主窗口只创建一次；重复调用只更新引用，避免重复注册 IPC。 */
export function registerDetailWindow(win: BrowserWindow): void {
  mainWindow = win
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    if (detailWindow && !detailWindow.isDestroyed()) detailWindow.close()
  })
  if (registered) return
  registered = true

  ipcMain.handle(DetailWindowChannel.open, (event, raw: unknown) => {
    const sender = BrowserWindow.fromWebContents(event.sender)
    if (sender && !sender.isDestroyed()) mainWindow = sender
    const request = (raw ?? {}) as DetailWindowOpenRequest
    if (!request || typeof request.dir !== 'string' || !request.dir) return false
    return openDetailWindow(request)
  })

  ipcMain.handle(DetailWindowChannel.close, (event) => {
    // 主窗口的「收回」和弹窗自己的关闭按钮都能关；只认我们自己的两个窗口。
    const sender = BrowserWindow.fromWebContents(event.sender)
    if (!sender) return
    if (detailWindow && !detailWindow.isDestroyed()) detailWindow.close()
  })

  ipcMain.handle(DetailWindowChannel.ensureVisible, (event) => {
    const sender = BrowserWindow.fromWebContents(event.sender)
    if (sender && !sender.isDestroyed()) fitWindowToWorkArea(sender)
  })

  // 会话列表动作只有一份实现：全部转给主窗口 ChatView。
  ipcMain.on(DetailWindowChannel.selectConversation, (_event, raw: unknown) => {
    const id = Number(raw)
    if (!Number.isSafeInteger(id) || id <= 0 || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(DetailWindowChannel.selectConversation, id)
  })
  ipcMain.on(DetailWindowChannel.renameConversation, (_event, raw: unknown) => {
    const id = Number(raw)
    if (!Number.isSafeInteger(id) || id <= 0 || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(DetailWindowChannel.renameConversation, id)
  })
  ipcMain.on(DetailWindowChannel.removeConversation, (_event, raw: unknown) => {
    const id = Number(raw)
    if (!Number.isSafeInteger(id) || id <= 0 || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(DetailWindowChannel.removeConversation, id)
  })
  ipcMain.on(DetailWindowChannel.acknowledgeRun, (_event, raw: unknown) => {
    const id = Number(raw)
    if (!Number.isSafeInteger(id) || id <= 0 || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(DetailWindowChannel.acknowledgeRun, id)
  })
  ipcMain.on(DetailWindowChannel.setActiveConversation, (_event, raw: unknown) => {
    activeConversationId = Number.isSafeInteger(Number(raw)) && Number(raw) > 0 ? Number(raw) : null
    if (detailWindow && !detailWindow.isDestroyed()) {
      detailWindow.webContents.send(DetailWindowChannel.activeConversation, activeConversationId)
    }
  })
  ipcMain.on(DetailWindowChannel.requestActive, (event) => {
    const sender = BrowserWindow.fromWebContents(event.sender)
    if (!sender || sender.isDestroyed()) return
    sender.webContents.send(DetailWindowChannel.activeConversation, activeConversationId)
  })
  ipcMain.on(DetailWindowChannel.conversationsChanged, () => {
    if (!detailWindow || detailWindow.isDestroyed()) return
    detailWindow.webContents.send(DetailWindowChannel.conversationsChanged)
  })

  // 弹窗里的文件树点开文件：转给主窗口，它在自己的编辑器里打开。
  ipcMain.on(DetailWindowChannel.openFile, (_event, rel: unknown) => {
    const path = typeof rel === 'string' ? rel : ''
    if (!path || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(DetailWindowChannel.openFile, path)
  })
}
