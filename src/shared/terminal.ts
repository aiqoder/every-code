/**
 * 终端：主进程与渲染层共用的通道名、请求/响应类型。
 *
 * 主进程负责起 pty（node-pty），渲染层只拿数据往 xterm 里写。
 * 会话按「宿主窗口 + 会话 id」隔离：一个窗口能开多个终端，别的窗口碰不到。
 */

export const TerminalChannel = {
  /** 询问本机是否可用（node-pty 是否加载成功、默认 shell 是谁） */
  availability: 'terminal:availability',
  /** 新建会话（新页签），返回 id 与尺寸 */
  create: 'terminal:create',
  /** 接上一个已有会话（切换页签、重新打开面板），返回历史输出 */
  attach: 'terminal:attach',
  /** 列出本窗口还活着的会话，面板重开时用它恢复页签 */
  list: 'terminal:list',
  /** 键盘输入，高频，走 send 不走 invoke */
  write: 'terminal:write',
  /** 窗口尺寸变化，高频，走 send */
  resize: 'terminal:resize',
  /** 关闭会话（杀进程） */
  kill: 'terminal:kill',
  /** 主进程 → 渲染层：会话增删变化（后台小坞与角标靠它刷新） */
  changed: 'terminal:changed',
  /** 主进程 → 渲染层：输出数据 */
  data: 'terminal:data',
  /** 主进程 → 渲染层：进程退出 */
  exit: 'terminal:exit',
  /** 渲染层 → 主进程：上报当前激活的终端会话（AI 工具默认操作它） */
  active: 'terminal:active',
  /** 查询当前激活的终端会话（调试/测试用） */
  getActive: 'terminal:get-active'
} as const

/**
 * 单窗口最多同时保留几个终端。
 * 终端按「窗口 + 目录」常驻，超出上限时淘汰最早创建的那个（而不是拒绝新建）。
 */
export const TERMINAL_MAX_SESSIONS = 6

/** 每个会话保留的历史输出上限（字符数）。用于重新打开面板时接上之前的画面。 */
export const TERMINAL_REPLAY_LIMIT = 200_000

export const TERMINAL_DEFAULT_COLS = 100
export const TERMINAL_DEFAULT_ROWS = 24

/** 终端尺寸上限，防止异常值把 pty 撑坏。 */
export const TERMINAL_MAX_DIMENSION = 1000

export interface TerminalAvailability {
  available: boolean
  /** 不可用原因，可以直接展示给用户 */
  reason?: string
  /** 当前平台，界面按它决定文案细节 */
  platform: string
  /** 默认 shell 的可执行文件路径与展示名，例如 /bin/zsh、powershell.exe */
  shellPath?: string
  shellLabel?: string
  /** 没有工作目录时终端落在哪儿 */
  fallbackCwd?: string
}

export interface TerminalCreateRequest {
  /** 工作目录；不传或不存在就用 home */
  cwd?: string
  cols?: number
  rows?: number
  /** 传了就开 SSH 远程会话而不是本地 shell */
  sshProfileId?: string
}

export interface TerminalSessionInfo {
  id: string
  /** 页签标题，同目录内自动编号：zsh、zsh 2、zsh 3… */
  title: string
  /** shell 展示名，例如 zsh / bash / PowerShell */
  shell: string
  cwd: string
  cols: number
  rows: number
  /** 创建时间，页签按它排序 */
  createdAt: number
  /**
   * 页签来源。缺省视为用户自己开的终端（user）。
   * ai：shell_exec 后台会话镜像进来的只读页签。
   * ssh：SSH 远程会话（本地 shell 与远程会话共用同一套页签/工具）。
   */
  origin?: 'user' | 'ai' | 'ssh'
  /** 本地 shell 还是 SSH 远程；缺省 local */
  kind?: 'local' | 'ssh'
  /** ssh 会话的 user@host 标识 */
  remote?: string
  /** 只读页签：不接收键盘输入（AI 镜像页签用） */
  readonly?: boolean
  /** 用途说明，shell_exec 传的 description，显示在页签 tooltip 上 */
  description?: string
  /** 进程已退出：页签会保留到后台清理前，attach 时仍能查看历史输出 */
  exited?: boolean
}

export interface TerminalAttachRequest {
  id: string
  cols?: number
  rows?: number
}

export interface TerminalCreateResult {
  info: TerminalSessionInfo
  /** 会话的历史输出，接上页签时先写进 xterm，画面能接上 */
  replay: string
}

export interface TerminalDataEvent {
  id: string
  data: string
}

export interface TerminalExitEvent {
  id: string
  exitCode: number
  signal?: number
}
