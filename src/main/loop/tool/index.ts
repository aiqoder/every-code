import { resolve } from 'path'
import { getWorkspace } from '../agent/workspace'
import { callJsTool, inspectJsTools } from './jsTool'
import type { LoopToolInfo } from '../../../shared/loop'

/** 读文件、改代码和执行命令由内置包与用户安装包的 tools/*.js 提供。 */
export function listTools(): string[] {
  return inspectJsTools().tools.map((tool) => tool.name)
}

export function listToolCatalog(): LoopToolInfo[] {
  return inspectJsTools().tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    source: tool.source
  }))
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
  meta?: { agentId?: string; workspace?: unknown }
): Promise<string> {
  const key = name.trim()
  const tool = inspectJsTools().tools.find((item) => item.name === key)
  if (!tool) throw new Error(`未知工具: ${name}`)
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
