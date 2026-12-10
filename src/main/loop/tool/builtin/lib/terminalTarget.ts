import { terminalRegistry } from '../../../../terminal/session'

/**
 * 解析 shell_exec 的 session_id：客户端不做任何隐式记忆，是否沿用某个终端
 * 完全由模型决定——上一次结果里的 session_id / terminal 字段就是它可用的线索。
 *
 * - 具体会话 id：直接用；
 * - "active"：用当前激活的终端页签（用户正盯着的那块屏幕，含本地 shell 与 SSH）；
 * - "new"：返回 null，由调用方新建 AI 终端页签（与历史「省略 session_id」等价）。
 *
 * 显式指定但会话不存在时抛错，并提示可用会话列表。
 */
export interface TerminalTarget {
  id: string
}

export function resolveTerminalTarget(raw: Record<string, unknown>): TerminalTarget | null {
  const explicit = raw.session_id
  if (explicit !== undefined && explicit !== null && typeof explicit !== 'string') {
    throw new Error('session_id 必须是非空字符串；传 "active" 表示当前激活页签')
  }
  const label = typeof explicit === 'string' ? explicit.trim() : ''
  const lower = label.toLowerCase()
  if (lower === 'new') return null
  if (lower === 'active') return { id: activeOrThrow() }
  if (label) return { id: label }
  if (explicit !== undefined && explicit !== null) {
    throw new Error('session_id 必须是非空字符串；传 "active" 表示当前激活页签')
  }
  return null
}

function activeOrThrow(): string {
  const active = terminalRegistry.getActiveTerminalId()
  if (active) return active
  const alive = terminalRegistry
    .listAll()
    .filter((info) => !info.exited)
    .map((info) => `${info.id}（${info.title}）`)
  if (alive.length === 0) {
    throw new Error('没有可操作的终端：请先在详情面板打开一个终端页签，或连接一台 SSH 服务器')
  }
  throw new Error(
    `当前没有激活的终端页签。可用的会话：${alive.join('、')}。可让用户点一下目标页签，或用 session_id 指定。`
  )
}
