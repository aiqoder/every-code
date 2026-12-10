import { resolve } from 'path'
import { getWorkspace } from '../agent/workspace'
import { readAgentConfig } from '../local/agentConfig'
import { agentPackageOfTool } from '../local/agentPackage'
import { callJsTool, findJsTool, inspectJsTools, loadJsToolAt } from './jsTool'
import type { CallMetadata, ToolDefinition } from 'chengzi-agent-sdk'
import type { LoopToolInfo } from '../../../shared/loop'

/** 读文件、改代码和执行命令由随软件发布的内置工具与 <数据根>/tools 提供。 */
export function listTools(): string[] {
  return inspectJsTools().tools.map((tool) => tool.name)
}

export function listToolCatalog(): LoopToolInfo[] {
  return inspectJsTools().tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    source: tool.source,
    toolVersion: tool.toolVersion
  }))
}

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  meta?: {
    agentId?: string
    workspace?: unknown
    toolVersion?: string
    folder?: string
    toolCallId?: string
  }
): Promise<string> {
  const key = name.trim()
  const folder = (meta?.folder || '').trim()
  // 帧上带路径就按路径加载：同名工具分属不同来源时，名字不足以定位到具体实现。
  const tool = folder ? loadJsToolAt(folder) : findJsTool(key)
  if (!tool) throw new Error(`未知工具: ${name}`)
  if (folder && tool.name !== key) {
    throw new Error(`工具文件 ${folder} 注册的是 ${tool.name}，与调用的 ${key} 不一致`)
  }
  // 服务端按全局工具库里的定义版本调用；本机实现必须同版本，否则宁可报错也不跑错语义。
  // 旧服务端帧上没有 toolVersion，按兼容处理，不做校验。
  const want = (meta?.toolVersion || '').trim()
  if (want && want !== tool.toolVersion) {
    throw new Error(
      `工具版本不匹配：服务端调用 ${key}@${want}，本机为 ${key}@${tool.toolVersion}。请升级客户端或服务端工具定义`
    )
  }
  // 安装包带来的工具能拿到包自带配置界面保存的那份值；用户自建工具没有。
  const owner = folder ? agentPackageOfTool(folder) : null
  const out = await callJsTool(tool, args, {
    workspace: toolWorkspace(meta?.workspace),
    env: owner ? readAgentConfig(owner.id) : {},
    agentId: (meta?.agentId || '').trim(),
    packageDir: owner ? owner.dir : '',
    toolCallId: (meta?.toolCallId || '').trim()
  })
  return out
}

/**
 * 工具本次执行的目录：帧上带了就用它，并且只在本调用内生效。
 * 没带时（旧服务端 / 前台旧链路）退回全局工作目录。
 */
/**
 * 执行通道按帧解析工具：帧上有 folder 就按路径取实现，并带上该包的配置。
 * 与 runTool 共用同一套校验，避免两条链路对同一个工具给出不同结论。
 */
export function resolveToolForFrame(
  name: string,
  meta: CallMetadata | undefined
): ToolDefinition | undefined {
  const folder = String(meta?.folder || '').trim()
  let tool:
    ReturnType<typeof loadJsToolAt> | ReturnType<typeof inspectJsTools>['tools'][number] | undefined
  try {
    tool = folder ? loadJsToolAt(folder) : findJsTool(name)
  } catch (err) {
    console.warn('[tool] 工具文件不可用：', err instanceof Error ? err.message : String(err))
    return undefined
  }
  if (!tool) return undefined
  return {
    name: tool.name,
    version: tool.toolVersion,
    description: tool.description,
    parameters: tool.parameters,
    run: (args, ctx) =>
      runTool(name, args, {
        agentId: String(ctx.agentId || '').trim(),
        workspace: ctx.workspace,
        toolVersion: meta?.toolVersion,
        folder,
        // 这次调用的锚点用帧 id（执行通道给 ctx.toolCallId），meta.id 是库条目主键，
        // 预定义客户端工具留空，拿它当锚点会让工具卡片挂不上。
        toolCallId: String(ctx.toolCallId || meta?.id || '').trim()
      })
  }
}

function toolWorkspace(fromFrame: unknown): string {
  const picked = typeof fromFrame === 'string' ? fromFrame.trim() : ''
  if (picked) return resolve(picked)
  return getWorkspace()
}
