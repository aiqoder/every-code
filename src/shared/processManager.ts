/**
 * 进程管理器面板：主进程与界面之间只交换这一组数据。
 *
 * 面板列的是 shell_exec（及其后台任务）拉起的进程，与用户自己的终端页签无关；
 * 命名上按「进程管理」这套走，不再挂在 AI 名下。
 */

export const ProcessManagerChannel = {
  tree: 'process-manager:tree',
  kill: 'process-manager:kill'
} as const

/** 结束请求：有会话按会话杀，有 pgid 按整组杀，只剩 pid 就单杀。 */
export interface ProcessKillRequest {
  sessionId?: number
  pgid?: number
  pid?: number
  /** 环境标记：用来补杀逃出进程组的后代 */
  tag?: string
}

/** 进程树节点：一行就是一个真实进程，children 按 ppid 挂进来。 */
export interface ProcessNode {
  pid: number
  ppid: number
  pgid: number
  /** 展示名：可读的命令行（`npm run dev`、`node server.js`），过长会截断 */
  name: string
  /** 完整命令行，给 title 用 */
  command: string
  /** ps 的 pcpu：占一个核的百分比，0~100 每核 */
  cpu: number
  /** 常驻内存，KB（ps 的 rss 口径） */
  memoryKb: number
  /** 是不是进程组首领：是的话「结束」按整组杀更干净 */
  leader: boolean
  origin: ProcessOrigin
  tag: string
  /** shell_exec 会话号（只有 pty 会话的首领才有） */
  sessionId: number | null
  /** 后台任务 id（bash_1） */
  taskId: string | null
  /** 会话描述 / 终端页签标题 */
  title?: string
  cwd?: string
  elapsedMs: number
  children: ProcessNode[]
}

export interface ProcessTree {
  /** 主应用自己（Electron 主进程）；ps 读不到时为 null */
  root: ProcessNode | null
  /** 逃出进程树、但还带着标记的残留组（& / nohup / 关页签留下的） */
  detached: ProcessInfo[]
}

export type ProcessStatus = 'running' | 'completed' | 'failed' | 'killed'

/** 进程是从哪儿来的：shell_exec（含后台任务）、用户终端页签，还是主应用拉起但没登记的进程组。 */
export type ProcessOrigin = 'shell_exec' | 'terminal' | 'app'

export interface ProcessInfo {
  /**
   * session：还活着的 shell_exec 会话；
   * detached：会话的 shell 已经退出，但进程组里还有活着的子孙（&、nohup、关页签留下的）
   */
  kind: 'session' | 'detached'
  /** 来源：AI 工具起的命令，或用户在终端里手动跑的进程 */
  origin: ProcessOrigin
  /** shell_exec 会话号；detached 行为 null（会话已经不在了） */
  sessionId: number | null
  /** 后台任务 id（bash_1），前台会话为 null */
  taskId: string | null
  /** 组首领 pid；detached 时首领已退出，这里填 pgid */
  pid: number
  /** 进程组号，kill 时按它整组结束 */
  pgid: number
  /** 环境标记（EVERYCODE_AI_TAG 的值），认领游离进程用 */
  tag: string
  /** 组里还活着的进程数（不含首领自己） */
  memberCount: number
  /** 组里残留进程的 pid 与命令（最多取几条，供面板展示） */
  members: Array<{ pid: number; command: string }>
  /** 是否为「shell 已退出、子孙还在跑」的残留组 */
  detached: boolean
  /** 实际执行的命令原文 */
  command: string
  /** 页签标题（description 优先） */
  title: string
  cwd: string
  status: ProcessStatus
  background: boolean
  /** explicit / timeout / foreground */
  reason: string
  tty: boolean
  startedAt: number
  elapsedMs: number
}
