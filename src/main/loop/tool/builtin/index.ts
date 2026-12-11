import type { BuiltinToolDefinition } from '../types'
import { readTool } from './tools/read'
import { writeTool } from './tools/write'
import { editTool } from './tools/edit'
import { rmTool } from './tools/rm'
import { findTool } from './tools/find'
import { grepTool } from './tools/grep'
import { shellExecTool } from './tools/shell_exec'
import { shellFileTool } from './tools/shell_file'
import { shellSessionListTool } from './tools/shell_session_list'
import { writeStdinTool } from './tools/write_stdin'
import { bashOutputTool } from './tools/bash_output'
import { killShellTool } from './tools/kill_shell'
import { webFetchTool } from './tools/webfetch'
import { agentBrowserCodemodeTool } from './tools/agent_browser_codemode'

/**
 * 随软件发布的内置工具。直接编译进主进程包，启动即可用：不读磁盘、不 require 外部文件、
 * 不占用户安装目录，用户和插件也不能用同名工具顶掉它们。
 *
 * 工具实现放在 lib/，只由这里的 tools/* 调用；用户和插件工具仍是运行期加载的 CommonJS。
 */
export const builtinTools: BuiltinToolDefinition[] = [
  readTool,
  writeTool,
  editTool,
  rmTool,
  findTool,
  grepTool,
  shellExecTool,
  shellFileTool,
  shellSessionListTool,
  writeStdinTool,
  bashOutputTool,
  killShellTool,
  webFetchTool,
  agentBrowserCodemodeTool
]

export function builtinToolNames(): string[] {
  return builtinTools.map((tool) => tool.name)
}
