import { hostname } from 'node:os'
import { resolve } from 'node:path'
import { BrowserWindow } from 'electron'
import {
  ChengziAgentClient,
  type CallMetadata,
  type ExecutionAgent,
  type ExecutionStatus,
  type ToolDefinition
} from 'chengzi-agent-sdk'
import type { LoopExecutionStatus } from '../../shared/loop'
import { readSession } from '../session'
import { getWorkspace } from './agent/workspace'
import { systemInfo } from './inventory'
import { callMcpTool } from './mcp/manager'
import { ensureClientId, redactOutbound, sessionRuntimeEnv } from './client'
import { ensureLocalMcp } from './local/mcp'
import { callJsTool, inspectJsTools } from './tool/jsTool'

/**
 * 本机执行通道。WebSocket、心跳、重连、帧分发都由 SDK 的 ExecutionAgent 负责，
 * 这里只把每次调用的实现接到本机工具、技能、MCP 与登录态上。
 *
 * 渲染层不再直连 /clients/ws：它通过 IPC 启停这条连接并订阅状态，
 * 因此关掉页面后连接不会跟着断。
 */

let agent: ExecutionAgent | null = null
let agentKey = ''
let starting: Promise<LoopExecutionStatus> | null = null

/** 启动（或复用）执行通道，返回当前状态。未登录时回到 idle。 */
export function startExecution(legacyClientId = ''): Promise<LoopExecutionStatus> {
  if (starting) return starting
  starting = start(legacyClientId).finally(() => {
    starting = null
  })
  return starting
}

async function start(legacyClientId: string): Promise<LoopExecutionStatus> {
  const session = readSession()
  const clientId = ensureClientId(legacyClientId)
  if (!session.apiBase || !session.apiKey || !clientId) {
    await stopExecution()
    return 'idle'
  }
  const key = `${session.apiBase}\n${session.apiKey}\n${clientId}`
  // 连接本机 MCP；失败不阻塞执行通道，页面上的「同步」会再试一次。
  void ensureLocalMcp().catch((err) => {
    console.warn('[execution] 本机 MCP 连接失败：', err instanceof Error ? err.message : String(err))
  })
  if (agent && agentKey === key) {
    if (!agent.isOpen) await agent.start().catch(() => undefined)
    return agent.status
  }

  await stopExecution()
  const client = new ChengziAgentClient({
    baseUrl: session.apiBase,
    auth: { apiKey: session.apiKey },
    clientId,
    clientName: hostname(),
    timeoutMs: 15_000,
    logger: executionLogger()
  })
  const next = client.execution({
    clientId,
    clientName: hostname(),
    workspace: getWorkspace(),
    resolveTool: resolveLocalTool,
    // MCP 连接仍由 every-code 自己管理（配置拉取、连接与工具目录都在渲染层同步）。
    callMcp: (server, tool, args) => callMcpTool(server, tool, args),
    systemInfo,
    redactResult: redactOutbound,
    skillEnv: () => sessionRuntimeEnv(),
    skillTimeoutMs: 120_000,
    toolCallTimeoutMs: 150_000,
    syncMcpOnStart: false,
    logger: executionLogger()
  })
  next.onStatus((status) => broadcast(status))
  agent = next
  agentKey = key
  await next.start().catch((err) => {
    console.warn('[execution] 连接失败：', err instanceof Error ? err.message : String(err))
  })
  return next.status
}

/** 页面全部释放后停止连接；下次需要时再按当前登录态重建。 */
export async function stopExecution(): Promise<void> {
  const closing = agent
  agent = null
  agentKey = ''
  if (!closing) return
  await closing.dispose().catch(() => undefined)
  broadcast('closed')
}

/** 工作目录变化时同步给执行通道；没有连接时忽略。 */
export function updateExecutionWorkspace(workspace: string): void {
  try {
    agent?.setWorkspace(workspace)
  } catch {
    // 空目录等无效值由 SDK 拒绝，保持原目录。
  }
}

/**
 * 按调用方智能体解析工具：内置工具、能力中心工具与各包自带的 .js 工具都在这里，
 * 所以不需要预先把每个智能体的工具注册进 SDK 的静态注册表。
 */
function resolveLocalTool(name: string, _meta: CallMetadata): ToolDefinition | undefined {
  const tool = inspectJsTools().tools.find((item) => item.name === name)
  if (!tool) return undefined
  return {
    name: tool.name,
    version: tool.toolVersion,
    description: tool.description,
    parameters: tool.parameters,
    run: (args, ctx) =>
      callJsTool(tool, args, {
        workspace: workspaceOf(ctx.workspace),
        env: {},
        agentId: String(ctx.agentId || '').trim(),
        packageDir: ''
      })
  }
}

/** 帧上的目录只作用于这一次调用；没带时退回全局工作目录。 */
function workspaceOf(fromFrame: string | undefined): string {
  const picked = String(fromFrame || '').trim()
  return picked ? resolve(picked) : getWorkspace()
}

function broadcast(status: ExecutionStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('loop:execution-status', status)
  }
}

function executionLogger(): {
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
} {
  return {
    warn: (...args: unknown[]) => console.warn('[execution]', ...args),
    error: (...args: unknown[]) => console.error('[execution]', ...args)
  }
}
