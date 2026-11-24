/**
 * 用户终端（main/terminal）向「进程管理器」登记自己的 pty 会话。
 *
 * shell.ts 只知道自己用 shell_exec 拉起的进程；用户在终端页签里手动启动的
 * dev server / 构建脚本，进程表里本来没有记录。这里放一个登记点：终端模块
 * 把自己活着的会话（pgid = pty 的 pid、页签标题、目录）交出去，
 * 进程管理器在 ps 快照里按 pgid 找到它们的子孙，一起列出来。
 *
 * 和终端的镜像回调一样，状态挂在 globalThis 的 Symbol 上而不是模块作用域：
 * 打包器可能把小模块复制进不同 chunk，模块级变量会出现「登记到 A、读的是 B」的错位。
 */

export interface TerminalGroupInfo {
  /** pty 子进程的 pid，同时就是进程组号 */
  pgid: number
  /** 页签标题，如 zsh、zsh 2 */
  title: string
  cwd: string
  startedAt: number
}

export type TerminalGroupProvider = () => TerminalGroupInfo[]

interface Holder {
  provider: TerminalGroupProvider | null
}

const HOLDER_KEY = Symbol.for('everycode.terminalProcessGroups')

function holder(): Holder {
  const bag = globalThis as unknown as Record<symbol, Holder | undefined>
  const existing = bag[HOLDER_KEY]
  if (existing) return existing
  const created: Holder = { provider: null }
  bag[HOLDER_KEY] = created
  return created
}

/** 终端模块在 registerTerminal 时登记；测试环境没有终端就保持为空。 */
export function setTerminalGroupsProvider(fn: TerminalGroupProvider | null): void {
  holder().provider = fn
}

/** 读当前终端会话快照；没有登记（或抛错）时返回空表，不影响进程列表本身。 */
export function readTerminalGroups(): TerminalGroupInfo[] {
  const provider = holder().provider
  if (!provider) return []
  try {
    return provider()
  } catch {
    return []
  }
}
