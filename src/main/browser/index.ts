import {
  app,
  BrowserWindow,
  ipcMain,
  session,
  webContents,
  WebContentsView,
  type WebContents
} from 'electron'
import { randomUUID } from 'crypto'
import { mkdirSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { dataRoot } from '../loop/paths'
import { reconnectAgentBrowserConnectors } from '../loop/mcp/manager'
import { bindAgentBrowserTab, browserCdpPort, startBrowserCdp } from './cdp'
import {
  BROWSER_DEFAULT_URL,
  BROWSER_MAX_TABS,
  BrowserChannel,
  type BrowserBounds,
  type BrowserChangedEvent,
  type BrowserCreateRequest,
  type BrowserOpenRequestEvent,
  type BrowserTabCreatedEvent,
  type BrowserTabInfo,
  type BrowserWindowFocusEvent
} from '../../shared/browser'
import { normalizeBrowserUrl } from './appShell'
import { chromeUserAgent } from './ua'
import { detailPanelWindow } from '../detailWindow'
import { registerBrowserHostHooks } from './hostHooks'

export { normalizeBrowserUrl } from './appShell'

/**
 * 内嵌浏览器的主进程侧。
 *
 * 选型 WebContentsView（Electron 30+ 的新 API）：它是一个真正的 Chromium 视图，
 * 叠在窗口内容之上，能打开任意站点，不受 iframe 的 X-Frame-Options / frame-ancestors
 * 限制。代价是它不受 CSS 约束 —— 渲染层必须用一个占位 div 把矩形报上来，并在
 * 任何会盖住它的浮层出现时显式隐藏。
 *
 * 会话由创建它的窗口独占：窗口销毁时连同 webContents 一起关闭。使用独立
 * persist: 分区，站点的登录态、缓存与主窗口隔离，互不污染。
 */

const BROWSER_PARTITION = 'persist:everycode-browser'
/** 给外部工具（agent-browser / 脚本）看的端口与标签映射，放在数据根下。 */
const CDP_STATE_FILE = 'browser-cdp.json'

interface Tab {
  id: string
  view: Electron.WebContentsView
  ownerId: number
  createdAt: number
  scope?: string
  title: string
  url: string
  loading: boolean
  faviconUrl?: string
  /** CDP target id：agent-browser 靠它在 /json/list 里精确切到本标签 */
  targetId?: string
  /** 是否渲染层当前激活的标签（工具侧据此判断「当前页」） */
  active: boolean
  /** 关标签时清掉：防止已销毁的 webContents 继续触发 before-input-event 等事件回推 */
  disposed: boolean
}

const tabs = new Map<string, Tab>()
const owners = new Set<number>()
let registered = false

function ownerOf(id: number): WebContents | null {
  const wc = webContents.fromId(id)
  if (!wc || wc.isDestroyed()) return null
  return wc
}

function sendToOwner(ownerId: number, channel: string, payload: unknown): void {
  const wc = ownerOf(ownerId)
  if (!wc) return
  wc.send(channel, payload)
}

function infoOf(tab: Tab): BrowserTabInfo {
  const wc = tab.view.webContents
  return {
    id: tab.id,
    title: tab.title || tab.url,
    url: tab.url,
    loading: tab.loading,
    canGoBack: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
    canGoForward: !wc.isDestroyed() && wc.navigationHistory.canGoForward(),
    faviconUrl: tab.faviconUrl,
    scope: tab.scope,
    createdAt: tab.createdAt
  }
}

function notifyChanged(tab: Tab): void {
  if (tab.disposed) return
  sendToOwner(tab.ownerId, BrowserChannel.changed, {
    tab: infoOf(tab)
  } satisfies BrowserChangedEvent)
}

/** 页面导航完成后同步 url / title / 前进后退态。 */
function syncFromWebContents(tab: Tab): void {
  if (tab.disposed) return
  const wc = tab.view.webContents
  if (wc.isDestroyed()) return
  tab.url = wc.getURL() || tab.url
  const title = wc.getTitle()
  if (title) tab.title = title
  notifyChanged(tab)
  scheduleCdpState()
}

// ---- CDP：端口、targetId、当前页 ----

let cdpStateTimer: NodeJS.Timeout | null = null

function cdpTabInfo(tab: Tab): Record<string, unknown> {
  return {
    tabId: tab.id,
    targetId: tab.targetId ?? '',
    title: tab.title || tab.url,
    url: tab.url,
    active: tab.active
  }
}

/**
 * 把「端口 + 标签 → targetId + 当前激活页」写到 <数据根>/browser-cdp.json。
 *
 * agent-browser 连上 CDP 后默认会落到第一个 page target（也就是应用主界面），
 * 必须拿 targetId 显式 `tab <targetId>` 才是在驱动用户看着的那个网页。
 * 写文件而不是只发 IPC：模型和脚本都能直接读，不依赖渲染层是否在场。
 */
function writeCdpState(): void {
  const port = browserCdpPort()
  if (!port) return
  const live = Array.from(tabs.values()).filter((tab) => !tab.disposed)
  const active = live.find((tab) => tab.active) ?? null
  const payload = {
    port,
    updatedAt: new Date().toISOString(),
    /** agent-browser 的默认会话名，命令里不写 --session 时用它 */
    session: process.env.AGENT_BROWSER_SESSION || '',
    active: active ? cdpTabInfo(active) : null,
    tabs: live.map(cdpTabInfo)
  }
  try {
    mkdirSync(dataRoot(), { recursive: true })
    writeFileSync(join(dataRoot(), CDP_STATE_FILE), `${JSON.stringify(payload, null, 2)}\n`, {
      mode: 0o600
    })
  } catch {
    // 状态文件写不进去不影响浏览器本身
  }
  process.env.EVERYCODE_BROWSER_TARGET = active?.targetId || ''
}

function scheduleCdpState(): void {
  if (cdpStateTimer) return
  cdpStateTimer = setTimeout(() => {
    cdpStateTimer = null
    writeCdpState()
  }, 150)
  cdpStateTimer.unref?.()
}

/**
 * 把 webContents 对到 CDP targetId。
 *
 * 页面还没建好 / devtools 已经占用 debugger 时会失败，下一次 did-finish-load
 * 再试；targetId 一旦拿到就不再变，导航不会换 target。
 */
async function captureTargetId(tab: Tab): Promise<void> {
  if (tab.disposed || tab.targetId) return
  const wc = tab.view.webContents
  if (wc.isDestroyed()) return
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    const info = (await wc.debugger.sendCommand('Target.getTargetInfo')) as {
      targetInfo?: { targetId?: string }
    }
    const id = info?.targetInfo?.targetId
    if (!id || tab.disposed) return
    tab.targetId = id
    if (tab.active) {
      process.env.EVERYCODE_BROWSER_TARGET = id
      scheduleAgentBrowserRebind(id)
    }
    scheduleCdpState()
  } catch {
    // 下次 did-finish-load 再试
  }
}

/** 渲染层切换激活标签：同一窗口只保留一个 active。 */
function setActiveTab(tab: Tab): void {
  for (const item of tabs.values()) {
    if (item.ownerId === tab.ownerId) item.active = item === tab
  }
  process.env.EVERYCODE_BROWSER_TARGET = tab.targetId || ''
  scheduleCdpState()
  // 新窗口/新挂载的标签可能还没抓到 CDP targetId，先补一次，抓到后会自己 re-bind。
  if (!tab.targetId) void captureTargetId(tab)
  else scheduleAgentBrowserRebind(tab.targetId)
}

/**
 * 让 AI 的 agent-browser 会话跟着「当前标签」走。
 *
 * 只写状态文件不够：MCP 连接器是常驻进程，它启动时就记住了当时的标签（通常是
 * 应用主界面）。所以先把共享会话绑定到新标签，再重建连接，让新进程从绑定开始。
 * 连续切标签时合并成一次，避免反复拉起进程。
 */
let agentBrowserRebindTimer: ReturnType<typeof setTimeout> | null = null
let lastBoundTargetId = ''

function scheduleAgentBrowserRebind(targetId: string): void {
  if (!targetId || targetId === lastBoundTargetId) return
  lastBoundTargetId = targetId
  bindAgentBrowserTab(targetId)
  if (agentBrowserRebindTimer) clearTimeout(agentBrowserRebindTimer)
  agentBrowserRebindTimer = setTimeout(() => {
    agentBrowserRebindTimer = null
    void reconnectAgentBrowserConnectors()
  }, 400)
  agentBrowserRebindTimer.unref?.()
}

/**
 * 页面里的 target=_blank / window.open 一律不弹原生窗口，转给渲染层在面板里
 * 开新标签。只放行 http(s)；file: / javascript: 等直接丢弃。
 * 普通链接不经过这里，会按原行为在当前 view 内下钻。
 */
function guardNavigation(tab: Tab): void {
  const wc = tab.view.webContents
  wc.setWindowOpenHandler(({ url, disposition }) => {
    const normalized = normalizeBrowserUrl(url)
    if (normalized) {
      sendToOwner(tab.ownerId, BrowserChannel.openRequest, {
        tabId: tab.id,
        url: normalized,
        disposition
      } satisfies BrowserOpenRequestEvent)
    }
    return { action: 'deny' }
  })
  wc.on('will-navigate', (event, url) => {
    if (!normalizeBrowserUrl(url)) event.preventDefault()
  })
  // 新标签默认不弹文件选择/权限框，交给用户后续再加
  wc.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
}

function wireEvents(tab: Tab): void {
  const wc = tab.view.webContents
  const onNavigate = (): void => syncFromWebContents(tab)
  wc.on('did-navigate', onNavigate)
  wc.on('did-navigate-in-page', onNavigate)
  wc.on('did-finish-load', () => void captureTargetId(tab))
  wc.on('did-start-loading', () => {
    if (tab.disposed) return
    tab.loading = true
    notifyChanged(tab)
  })
  wc.on('did-stop-loading', () => {
    if (tab.disposed) return
    tab.loading = false
    syncFromWebContents(tab)
  })
  wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    // -3 = ERR_ABORTED（用户主动停止/跳转），不算失败
    if (tab.disposed || !isMainFrame || errorCode === -3) return
    tab.loading = false
    tab.title = `加载失败：${errorDescription}`
    tab.url = validatedUrl || tab.url
    notifyChanged(tab)
  })
  wc.on('page-title-updated', (_event, title) => {
    if (tab.disposed) return
    if (title) tab.title = title
    notifyChanged(tab)
    scheduleCdpState()
  })
  wc.on('page-favicon-updated', (_event, favicons) => {
    if (tab.disposed) return
    tab.faviconUrl = favicons[0]
    notifyChanged(tab)
  })
  // 页面聚焦时 ⌘W 不经过渲染层，这里拦下来转给渲染层关标签
  wc.on('before-input-event', (event, input) => {
    if (tab.disposed || input.type !== 'keyDown') return
    const isClose =
      (input.meta || input.control) && !input.shift && !input.alt && input.key.toLowerCase() === 'w'
    if (!isClose) return
    event.preventDefault()
    sendToOwner(tab.ownerId, BrowserChannel.closeHotkey, { tabId: tab.id })
  })
}

/** 是否有任意应用窗口处于焦点（Windows 用来决定是否隐藏页面）。 */
function hasFocusedWindow(): boolean {
  return BrowserWindow.getAllWindows().some((item) => !item.isDestroyed() && item.isFocused())
}

function watchOwner(ownerId: number): void {
  if (owners.has(ownerId)) return
  owners.add(ownerId)
  const wc = ownerOf(ownerId)
  // 窗口级焦点由主进程上报：渲染层的 window blur 在「点进 WebContentsView」时也会触发，
  // 拿它判断失焦会把正在看的网页直接藏起来，所以只认 BrowserWindow 的焦点事件。
  const win = wc ? BrowserWindow.fromWebContents(wc) : null
  const sendFocus = (): void =>
    sendToOwner(ownerId, BrowserChannel.windowFocus, {
      // macOS 上主窗口和独立窗口会互相抢焦点，按真实 blur 隐藏会让正在看的网页变空白；
      // 面板在哪，页面就一直可见，所以只有 Windows 保留按窗口焦点隐藏的旧行为。
      focused: process.platform === 'win32' ? hasFocusedWindow() : true
    } satisfies BrowserWindowFocusEvent)
  const onFocus = (): void => sendFocus()
  const onBlur = (): void => sendFocus()
  win?.on('focus', onFocus)
  win?.on('blur', onBlur)
  wc?.once('destroyed', () => {
    win?.removeListener('focus', onFocus)
    win?.removeListener('blur', onBlur)
    owners.delete(ownerId)
    for (const tab of Array.from(tabs.values())) {
      if (tab.ownerId === ownerId) disposeTab(tab)
    }
  })
}

function disposeTab(tab: Tab): void {
  if (tab.disposed) return
  tab.disposed = true
  tabs.delete(tab.id)
  const owner = ownerOf(tab.ownerId)
  const parent = owner ? BrowserWindow.fromWebContents(owner) : null
  const wc = tab.view.webContents
  if (parent && !parent.isDestroyed()) {
    try {
      parent.contentView.removeChildView(tab.view)
    } catch {
      // 父窗口已销毁：忽略
    }
  }
  if (!wc.isDestroyed()) {
    try {
      if (wc.debugger.isAttached()) wc.debugger.detach()
    } catch {
      // 已经随页面一起没了
    }
    wc.close()
  }
  if (tab.active) process.env.EVERYCODE_BROWSER_TARGET = ''
  sendToOwner(tab.ownerId, BrowserChannel.closed, { tabId: tab.id })
  scheduleCdpState()
}

/** 超出上限时淘汰最早的标签（与终端策略一致）。 */
function evictOldest(ownerId: number): void {
  const mine = Array.from(tabs.values())
    .filter((tab) => tab.ownerId === ownerId)
    .sort((a, b) => a.createdAt - b.createdAt)
  while (mine.length >= BROWSER_MAX_TABS) {
    const victim = mine.shift()
    if (!victim) break
    disposeTab(victim)
  }
}

function readCreateRequest(raw: unknown): BrowserCreateRequest {
  if (raw == null) return {}
  if (typeof raw !== 'object') throw new Error('浏览器创建参数必须是对象')
  const { url, scope } = raw as BrowserCreateRequest
  if (url !== undefined && typeof url !== 'string') throw new Error('浏览器地址必须是字符串')
  if (scope !== undefined && typeof scope !== 'string') throw new Error('浏览器 scope 必须是字符串')
  return { url, scope }
}

function createTab(owner: WebContents, raw: unknown): BrowserTabInfo {
  const parent = BrowserWindow.fromWebContents(owner)
  if (!parent || parent.isDestroyed()) throw new Error('找不到宿主窗口')
  const request = readCreateRequest(raw)
  const initialUrl = normalizeBrowserUrl(request.url) ?? BROWSER_DEFAULT_URL

  evictOldest(owner.id)

  const view = new WebContentsView({
    webPreferences: {
      partition: BROWSER_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  const tab: Tab = {
    id: randomUUID(),
    view,
    ownerId: owner.id,
    createdAt: Date.now(),
    scope: request.scope,
    title: initialUrl,
    url: initialUrl,
    loading: true,
    active: false,
    disposed: false
  }
  tabs.set(tab.id, tab)
  watchOwner(owner.id)

  parent.contentView.addChildView(view)
  // 先藏起来：等渲染层把占位 div 的矩形报上来再显示，避免闪一下盖在左上角
  view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
  view.setVisible(false)

  guardNavigation(tab)
  wireEvents(tab)
  void captureTargetId(tab)
  void tab.view.webContents.loadURL(initialUrl)
  notifyChanged(tab)
  scheduleCdpState()
  return infoOf(tab)
}

function readTab(rawId: unknown): Tab {
  if (typeof rawId !== 'string' || !rawId) throw new Error('浏览器标签 id 不能为空')
  const tab = tabs.get(rawId)
  if (!tab) throw new Error('浏览器标签不存在')
  return tab
}

function requireOwnership(owner: WebContents, tab: Tab): void {
  if (tab.ownerId !== owner.id) throw new Error('浏览器标签不属于当前窗口')
}

function navigate(tab: Tab, rawUrl: unknown): BrowserTabInfo {
  const url = normalizeBrowserUrl(rawUrl)
  if (!url) throw new Error('只支持 http(s) 地址')
  tab.url = url
  tab.loading = true
  void tab.view.webContents.loadURL(url)
  notifyChanged(tab)
  return infoOf(tab)
}

function readBounds(raw: unknown): BrowserBounds {
  if (!raw || typeof raw !== 'object') throw new Error('bounds 必须是对象')
  const { x, y, width, height, visible } = raw as BrowserBounds
  const nums = [x, y, width, height]
  if (!nums.every((value) => typeof value === 'number' && Number.isFinite(value))) {
    throw new Error('bounds 坐标必须是有限数字')
  }
  if (typeof visible !== 'boolean') throw new Error('bounds.visible 必须是布尔值')
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
    visible
  }
}

function applyBounds(tab: Tab, raw: unknown): void {
  const bounds = readBounds(raw)
  const view = tab.view
  if (bounds.width === 0 || bounds.height === 0) {
    view.setVisible(false)
    return
  }
  view.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
  view.setVisible(bounds.visible)
}

export function registerBrowser(): void {
  if (registered) return
  registered = true

  // 面板里的网页一律用 Chrome UA：会话级设置，之后新建的标签都继承。
  session.fromPartition(BROWSER_PARTITION).setUserAgent(chromeUserAgent())

  // CDP 端口要等 Chromium ready 后才写盘；拿到后再把状态文件铺出来。
  void startBrowserCdp().then((port) => {
    if (!port) return
    process.env.EVERYCODE_BROWSER_CDP_FILE = join(dataRoot(), CDP_STATE_FILE)
    scheduleCdpState()
  })

  ipcMain.handle(BrowserChannel.create, (event, raw: unknown) => createTab(event.sender, raw))

  ipcMain.handle(BrowserChannel.close, (event, rawId: unknown) => {
    const tab = readTab(rawId)
    requireOwnership(event.sender, tab)
    disposeTab(tab)
  })

  ipcMain.handle(BrowserChannel.list, (event) =>
    Array.from(tabs.values())
      .filter((tab) => tab.ownerId === event.sender.id)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(infoOf)
  )

  ipcMain.handle(BrowserChannel.navigate, (event, rawId: unknown, url: unknown) => {
    const tab = readTab(rawId)
    requireOwnership(event.sender, tab)
    return navigate(tab, url)
  })

  ipcMain.handle(BrowserChannel.back, (event, rawId: unknown) => {
    const tab = readTab(rawId)
    requireOwnership(event.sender, tab)
    const wc = tab.view.webContents
    if (!wc.isDestroyed() && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
  })

  ipcMain.handle(BrowserChannel.forward, (event, rawId: unknown) => {
    const tab = readTab(rawId)
    requireOwnership(event.sender, tab)
    const wc = tab.view.webContents
    if (!wc.isDestroyed() && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
  })

  ipcMain.handle(BrowserChannel.reload, (event, rawId: unknown) => {
    const tab = readTab(rawId)
    requireOwnership(event.sender, tab)
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.reload()
  })

  ipcMain.handle(BrowserChannel.stop, (event, rawId: unknown) => {
    const tab = readTab(rawId)
    requireOwnership(event.sender, tab)
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.stop()
  })

  // 高频：位置/显隐每次布局变化都发，走 send，失败静默
  ipcMain.on(BrowserChannel.setBounds, (event, rawId: unknown, rawBounds: unknown) => {
    try {
      const tab = readTab(rawId)
      requireOwnership(event.sender, tab)
      applyBounds(tab, rawBounds)
    } catch {
      // 标签刚被关闭 / 宿主已走：忽略
    }
  })

  // 当前激活标签：AI / agent-browser 用它决定驱动哪个页面
  ipcMain.on(BrowserChannel.setActive, (event, rawId: unknown) => {
    try {
      const tab = readTab(rawId)
      requireOwnership(event.sender, tab)
      setActiveTab(tab)
    } catch {
      // 标签刚被关闭：忽略
    }
  })

  app.once('before-quit', () => {
    for (const tab of Array.from(tabs.values())) disposeTab(tab)
    if (cdpStateTimer) {
      clearTimeout(cdpStateTimer)
      cdpStateTimer = null
    }
    // 退出后端口就没了，留着状态文件只会让工具连一个死端口
    try {
      unlinkSync(join(dataRoot(), CDP_STATE_FILE))
    } catch {
      // 没写过
    }
  })
}

/** 测试用：当前活着的标签数量。 */
export function browserTabCount(): number {
  return tabs.size
}

export interface BrowserTabSnapshot {
  id: string
  targetId: string
  url: string
  title: string
  active: boolean
}

/**
 * 给内置工具（AI 脚本）用的标签操作。
 *
 * CDP 的 Target.createTarget / closeTarget 在 Electron 上不可用，
 * 所以新建/关闭标签必须走应用自己的通道，和用户点「＋」效果一致。
 *
 * 面板弹成了独立窗口时，标签要挂在那个窗口上，否则页面渲染在别处、用户看不见。
 * 建完再把标签推给渲染层：工具是主进程直接建 view 的，渲染层不知道这枚标签，
 * 不通知的话面板还停在文件树上。
 */
export function createBrowserTabFromTool(url?: string, scope?: string): BrowserTabInfo {
  const windows = BrowserWindow.getAllWindows().filter(
    (item) => !item.isDestroyed() && item.webContents.getType() === 'window'
  )
  const popup = detailPanelWindow()
  const host = popup ?? windows[0]
  if (!host) throw new Error('找不到应用窗口，无法新建浏览器标签')
  const tab = createTab(host.webContents, { url: url ?? '', scope })
  // 广播给所有应用窗口：面板可能在主窗口，也可能在独立窗口，还可能正好在这期间搬家。
  // 渲染层按自己的目录分桶，不匹配的会自行忽略，比只发给当时的宿主更不容易丢标签。
  const payload: BrowserTabCreatedEvent = { tab }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.getType() !== 'window') continue
    win.webContents.send(BrowserChannel.tabCreated, payload)
  }
  return tab
}

export function listBrowserTabsFromTool(): BrowserTabSnapshot[] {
  return Array.from(tabs.values())
    .filter((tab) => !tab.disposed)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((tab) => ({
      id: tab.id,
      targetId: tab.targetId ?? '',
      url: tab.url,
      title: tab.title,
      active: tab.active
    }))
}

export function closeBrowserTabFromTool(id: string): boolean {
  const tab = tabs.get(id)
  if (!tab || tab.disposed) return false
  disposeTab(tab)
  return true
}

/**
 * 把工具当前绑定的标签顶到面板最前面。
 *
 * 标签可能是上一次调用建的（面板后来被文件树占住、或应用重启后只恢复了 targetId），
 * 这时候还要让用户看见：登记给渲染层并激活。
 */
export function focusBrowserTabFromTool(targetId: string): boolean {
  const id = String(targetId || '')
  if (!id) return false
  const tab = Array.from(tabs.values()).find((item) => !item.disposed && item.targetId === id)
  if (!tab) return false
  setActiveTab(tab)
  sendToOwner(tab.ownerId, BrowserChannel.tabCreated, {
    tab: infoOf(tab)
  } satisfies BrowserTabCreatedEvent)
  return true
}

/**
 * 详情面板在停靠态和独立窗口之间搬家时，把浏览器页面一起搬。
 *
 * WebContentsView 挂在窗口的 contentView 上：面板弹成独立窗口后，
 * 原来挂在主窗口上的页面还活着，但在新窗口里没有可见区域，用户看到的就是空白面板。
 */
function moveTabsHost(from: BrowserWindow, to: BrowserWindow): void {
  if (!from || from.isDestroyed() || !to || to.isDestroyed()) return
  const fromId = from.webContents.id
  for (const tab of tabs.values()) {
    if (tab.disposed || tab.ownerId !== fromId) continue
    try {
      from.contentView.removeChildView(tab.view)
    } catch {
      // 已经被移走/销毁就跳过，别因为一个标签炸掉整次搬家
    }
    to.contentView.addChildView(tab.view)
    tab.ownerId = to.webContents.id
    // 用的是 changed 而不是 tabCreated：搬家只是换了宿主窗口，标签还是同一枚，
    // 渲染层只要刷新标题/地址就行。发 tabCreated 会让接收窗口把它当「新标签」激活，
    // 连续搬几个标签就把用户原本的激活态冲成最后一个。
    to.webContents.send(BrowserChannel.changed, {
      tab: infoOf(tab)
    } satisfies BrowserChangedEvent)
  }
}

registerBrowserHostHooks({ opened: moveTabsHost, closed: moveTabsHost })
