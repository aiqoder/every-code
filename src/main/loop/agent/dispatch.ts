import { LoopMessage, LoopType } from '../../../shared/loop'
import { callMcpTool } from '../mcp/manager'
import { redactOutbound } from '../client'
import { readMarkdown, runScript } from '../skill/host'
import { runTool } from '../tool'

/** 处理服务端经 /clients/ws 下发的工具与技能帧，回包带上原来的 id。 */
export async function dispatch(message: LoopMessage): Promise<LoopMessage> {
  const id = message?.id || ''
  try {
    switch (message?.type) {
      case LoopType.ping:
        return { type: LoopType.pong, id }
      case LoopType.toolCall: {
        const { name, args } = decodeToolCall(message)
        // MCP 调用：按 slug 路由到已连接的 Server，不走本机 JS 工具。
        const mcpServer = (message.metadata?.mcpServer || '').trim()
        if (mcpServer) {
          const mcpTool = (message.metadata?.mcpTool || '').trim() || name
          return ok(LoopType.toolResult, id, await callMcpTool(mcpServer, mcpTool, args))
        }
        return ok(
          LoopType.toolResult,
          id,
          await runTool(name, args, {
            agentId: (message.metadata?.agentId || '').trim(),
            // 服务端这次调用自己的 id：工具行按它锚定到时间轴上的卡片。
            toolCallId: id,
            // 目录随帧传入，只作用于这一次调用；不改全局工作目录，
            // 后台任务交错执行时不会串到别的目录。
            workspace: message.metadata?.workspace,
            // 服务端按全局工具库里的定义版本调用；版本对不上就报错，不静默跑旧实现。
            toolVersion: message.metadata?.toolVersion,
            // 工具库条目带的本机路径：有就按路径加载，空串退回按名字查找。
            folder: (message.metadata?.folder || '').trim()
          })
        )
      }
      case LoopType.skillCall: {
        const args = asRecord(message.payload)
        const file = stringField(args, 'file') || 'SKILL.md'
        return ok(LoopType.skillResult, id, await readMarkdown(folderOf(message), file))
      }
      case LoopType.skillRunner: {
        const args = asRecord(message.payload)
        const script = stringField(args, 'script')
        const stdin = stringField(args, 'stdin')
        const list = Array.isArray(args.args) ? args.args.map((item) => String(item)) : []
        return ok(
          LoopType.skillRunnerResult,
          id,
          await runScript(folderOf(message), script, list, stdin)
        )
      }
      case LoopType.skillLoad: {
        const args = asRecord(message.payload)
        const file = stringField(args, 'file') || 'SKILL.md'
        return ok(LoopType.skillContent, id, await readMarkdown(folderOf(message), file))
      }
      default:
        return fail(id, `unknown message type: ${message?.type || ''}`)
    }
  } catch (err) {
    const replyType = resultType(message?.type)
    const text = err instanceof Error ? err.message : String(err)
    return { type: replyType, id, data: '', error: redactOutbound(text) }
  }
}

function ok(type: string, id: string, data: string): LoopMessage {
  return { type, id, data: redactOutbound(data), error: '' }
}

function fail(id: string, error: string): LoopMessage {
  return { type: LoopType.error, id, error: redactOutbound(error) }
}

function resultType(type: string | undefined): string {
  switch (type) {
    case LoopType.toolCall:
      return LoopType.toolResult
    case LoopType.skillRunner:
      return LoopType.skillRunnerResult
    case LoopType.skillLoad:
      return LoopType.skillContent
    default:
      return LoopType.skillResult
  }
}

function decodeToolCall(message: LoopMessage): { name: string; args: Record<string, unknown> } {
  const metaName = (message.metadata?.name || '').trim()
  if (metaName) {
    return { name: metaName, args: asRecord(message.payload) }
  }
  const payload = asRecord(message.payload)
  const name = stringField(payload, 'name')
  const rawArgs = payload.arguments
  if (typeof rawArgs === 'string') {
    return { name, args: asRecord(parseJson(rawArgs)) }
  }
  if (rawArgs && typeof rawArgs === 'object') {
    return { name, args: asRecord(rawArgs) }
  }
  return { name, args: payload }
}

function folderOf(message: LoopMessage): string {
  return (message.metadata?.folder || '').trim()
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    const parsed = parseJson(value)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function parseJson(value: string): unknown {
  const text = value.trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return value == null ? '' : String(value).trim()
}
