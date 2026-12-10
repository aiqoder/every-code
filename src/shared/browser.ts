/**
 * 内嵌浏览器：主进程与渲染层共用的通道名、请求/响应类型。
 *
 * 主进程用 WebContentsView 承载页面（OS 层叠在渲染层之上），渲染层只负责
 * 地址栏、标签条和一块占位 div —— 每帧把占位 div 的矩形报上来，主进程把 view
 * 摆到同样的位置。所以要显示/隐藏，渲染层必须显式发 setBounds({visible})，
 * CSS 挡不住 WebContentsView。
 *
 * 标签按「宿主窗口」隔离：一个窗口能开多个浏览器标签，别的窗口碰不到。
 */

export const BrowserChannel = {
  /** 新建标签（可带初始地址），返回标签信息 */
  create: 'browser:create',
  /** 关闭标签并销毁对应 webContents */
  close: 'browser:close',
  /** 列出本窗口还活着的标签，面板重开时用它恢复 */
  list: 'browser:list',
  /** 导航到地址（缺协议时自动补 https://） */
  navigate: 'browser:navigate',
  /** 后退 / 前进 / 刷新 / 停止 */
  back: 'browser:back',
  forward: 'browser:forward',
  reload: 'browser:reload',
  stop: 'browser:stop',
  /** 高频：渲染层把占位 div 的矩形报上来，主进程摆 view。走 send 不走 invoke */
  setBounds: 'browser:set-bounds',
  /** 主进程 → 渲染层：地址/标题/加载态/前进后退可用性变化 */
  changed: 'browser:changed',
  /** 主进程 → 渲染层：标签被关闭（含窗口销毁时的批量清理） */
  closed: 'browser:closed',
  /** 主进程 → 渲染层：在页面里按了 ⌘W（页面聚焦时按键不经过渲染层） */
  closeHotkey: 'browser:close-hotkey',
  /**
   * 主进程 → 渲染层：宿主窗口的系统焦点变化。
   *
   * 不能用渲染层的 window blur/focus 判断：点进 WebContentsView 时，页面焦点从
   * 渲染层挪到 view 的 webContents，渲染层同样会收到 blur，但它并不代表窗口失焦。
   * 只有 BrowserWindow 的 blur/focus 才是「切到别的应用」。
   */
  windowFocus: 'browser:window-focus',
  /** 渲染层 → 主进程：当前激活的是哪个标签（AI/agent-browser 靠它定位「当前页」）。 */
  setActive: 'browser:set-active',
  /**
   * 主进程 → 渲染层：页面里点了会开新窗口的链接（target=_blank / window.open）。
   *
   * 以前这里直接 shell.openExternal 交给系统浏览器，用户会突然离开应用。
   * 现在一律拒绝弹出原生窗口，改成让渲染层在当前面板里开一个新标签。
   */
  openRequest: 'browser:open-request',
  /**
   * 主进程 → 渲染层：应用窗口被要求跳到外部网页（AI / CDP 直接导航），改在详情面板打开。
   *
   * 界面窗口只该待在应用自己的页面上：AI 用 agent-browser 打开网页时，如果不拦，
   * 主窗口会被整个导航走，聊天界面直接消失。拦下来以后把地址转给面板，
   * 停靠面板和独立窗口都能接。
   */
  openInPanel: 'browser:open-in-panel',
  /**
   * 主进程 → 渲染层：AI（内置 Code Mode 工具）在面板里新建了一个标签。
   *
   * 工具是在主进程直接建 view 的，渲染层不参与，所以必须显式通知过去，
   * 让面板把标签补进标签栏、切到它、展开面板——否则页面只是后台存在，
   * 用户看到的面板还是原来的文件树。
   */
  tabCreated: 'browser:tab-created'
} as const

/** 单窗口最多同时保留几个浏览器标签，超出时淘汰最早创建的那个。 */
export const BROWSER_MAX_TABS = 8

/** 新标签没有地址时打开的首页。 */
export const BROWSER_DEFAULT_URL = 'https://www.bing.com'

export interface BrowserTabInfo {
  id: string
  title: string
  url: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  faviconUrl?: string
  /**
   * 标签归属的作用域（渲染层传工作目录）。主进程的标签是「按窗口」持有的，
   * 靠这个字段让「按目录分桶」的标签栏知道哪些标签属于当前目录。
   */
  scope?: string
  /** 进程内唯一的创建序，标签按它排序 */
  createdAt: number
}

export interface BrowserCreateRequest {
  /** 初始地址；不传或非法就用 BROWSER_DEFAULT_URL */
  url?: string
  /** 归属作用域，渲染层传当前工作目录 */
  scope?: string
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
  /** false 时隐藏 view（面板折叠、切到别的标签、有浮层盖住都必须发 false） */
  visible: boolean
}

/** 主进程推给渲染层的状态变化。 */
export interface BrowserChangedEvent {
  tab: BrowserTabInfo
}

/** 宿主窗口的系统焦点变化（与页面内焦点无关）。 */
export interface BrowserWindowFocusEvent {
  focused: boolean
}

/** 页面请求开新窗口：渲染层据此在面板里开新标签。 */
export interface BrowserOpenRequestEvent {
  /** 从哪个标签点出来的 */
  tabId: string
  /** 已规范化的 http(s) 地址 */
  url: string
  /** new-window / foreground-tab / background-tab 等，取自 Electron 的 disposition */
  disposition?: string
}

/** 应用窗口被要求跳到外部网页：渲染层在详情面板里打开它。 */
export interface BrowserPanelOpenEvent {
  /** 已规范化的 http(s) 地址 */
  url: string
}

/** AI 新建了浏览器标签：渲染层把这枚标签收进面板并激活。 */
export interface BrowserTabCreatedEvent {
  tab: BrowserTabInfo
}
