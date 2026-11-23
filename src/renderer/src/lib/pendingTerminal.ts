/**
 * 后台终端 → 前台终端 的待打开意图。
 *
 * 点小坞里的后台会话时，目标可能不在当前空间/目录：先把「要打开哪个会话」
 * 记在这里，路由跳过去后由 ChatView 挂载时取用，跟 todo 的待打开队列同一套思路。
 */
export interface TerminalOpenIntent {
  sessionId: string
  /** 会话所在目录；跨目录时要先切目录再打开 */
  cwd: string
  workspaceId: number
}

let pending: TerminalOpenIntent | null = null

export function setPendingTerminalOpen(intent: TerminalOpenIntent): void {
  pending = intent
}

export function takePendingTerminalOpen(): TerminalOpenIntent | null {
  const value = pending
  pending = null
  return value
}
