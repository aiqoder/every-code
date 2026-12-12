import type { BuiltinToolDefinition } from '../../types'
import { runShellSessionList } from '../lib/shell'

/**
 * 列出当前可操作的终端与会话。模型拿到完整句柄后才能决定沿用哪个终端、
 * 读哪个后台任务的输出、连哪台 SSH 服务器，而不是靠上一次结果里的 id 猜。
 */
export const shellSessionListTool: BuiltinToolDefinition = {
  name: 'shell_session_list',
  version: '1.1.0',
  description: [
    '列出当前可操作的会话/终端/服务器，不用猜 session_id。返回三组：',
    '- `terminals`：终端页签（用户本地终端、SSH、AI 只读镜像）。`session_id` 交给 `shell_exec` 在同一终端继续执行；`active` 标出用户正在看的那个；`readonly: true` 的 AI 镜像页签不能再写命令。',
    '- `backgrounds`：后台任务。`shell_id` 交给 `bash_output` 读输出、`kill_shell` 结束；其中的数字 `session_id` 交给 `write_stdin`。',
    '- `servers`：已保存的 SSH 服务器。未连接时用 `shell_exec({ server: name })` 连接；已连接时 `session_alive: true` 并带 `session_id`，可直接用。`shell_file` 传文件也用它。',
    '开始一段终端相关工作时先调用它，看清有哪些终端、后台任务和服务器再用对应工具。'
  ].join('\n'),
  parameters: [],
  run(args, ctx) {
    return runShellSessionList(args, ctx.workspace)
  }
}
