import { resolve } from 'path'
import { getWorkspace } from '../agent/workspace'
import { listRecords } from '../package/store'
import { callJsTool, inspectJsTools } from './jsTool'
import type { LoopToolInfo } from '../../../shared/loop'

/** 读文件、改代码和执行命令由随软件发布的内置工具、用户目录和已安装包的 tools/*.js 提供。 */
export function listTools(): string[] {
  return inspectJsTools().tools.map((tool) => tool.name)
}

export function listToolCatalog(): LoopToolInfo[] {
  return inspectJsTools().tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    source: tool.source,
    toolVersion: tool.toolVersion,
    packageId: tool.packageId || undefined,
    version: tool.packageId ? packageVersionOf(tool.packageId) : undefined
  }))
}

/** 上报清单时带上包版本，服务端可据此提示「服务端记录的包版本与本机不一致」。 */
function packageVersionOf(packageId: string): string | undefined {
  const record = listRecords().find((item) => item.id === packageId)
  return record?.version || undefined
}

export function toolNotes(): string[] {
  return inspectJsTools().notes
}

/** 内置包提供的工具名。用户安装包不能占用这些名字。 */
export function builtinToolNames(): string[] {
  return inspectJsTools()
    .tools.filter((tool) => tool.source === 'builtin')
    .map((tool) => tool.name)
}

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  meta?: { agentId?: string; workspace?: unknown; toolVersion?: string }
): Promise<string> {
  const key = name.trim()
  // 按调用方智能体解析：它目录里的副本优先于能力中心原件与别的包。
  const tool = inspectJsTools((meta?.agentId || '').trim()).tools.find((item) => item.name === key)
  if (!tool) throw new Error(`未知工具: ${name}`)
  // 服务端按全局工具库里的定义版本调用；本机实现必须同版本，否则宁可报错也不跑错语义。
  // 旧服务端帧上没有 toolVersion，按兼容处理，不做校验。
  const want = (meta?.toolVersion || '').trim()
  if (want && want !== tool.toolVersion) {
    throw new Error(
      `工具版本不匹配：服务端调用 ${key}@${want}，本机为 ${key}@${tool.toolVersion}。请升级客户端或服务端工具定义`
    )
  }
  return callJsTool(tool, args, {
    workspace: toolWorkspace(meta?.workspace),
    env: {},
    agentId: (meta?.agentId || '').trim(),
    packageDir: tool.packageDir
  })
}

/**
 * 工具本次执行的目录：帧上带了就用它，并且只在本调用内生效。
 * 没带时（旧服务端 / 前台旧链路）退回全局工作目录。
 */
function toolWorkspace(fromFrame: unknown): string {
  const picked = typeof fromFrame === 'string' ? fromFrame.trim() : ''
  if (picked) return resolve(picked)
  return getWorkspace()
}
