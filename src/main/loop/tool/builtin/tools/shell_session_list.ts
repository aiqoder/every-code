import type { BuiltinToolDefinition } from '../../types'
import { runShellSessionList } from '../lib/shell'

/**
 * 列出当前可操作的终端与会话。模型拿到完整句柄后才能决定沿用哪个终端、
 * 读哪个后台任务的输出，而不是靠上一次结果里的 id 猜。
 */
export const shellSessionListTool: BuiltinToolDefinition = {
  name: 'shell_session_list',
  version: '1.0.0',
  description: [
    '列出当前可操作的会话，不用猜 session_id。返回两组：',
    '- `terminals`：终端页签（用户本地终端、SSH、AI 只读镜像）。`session_id` 交给 `shell_exec` 在同一终端继续执行；`active` 标出用户正在看的那个；`readonly: true` 的 AI 镜像页签不能再写命令。',
    '- `backgrounds`：后台任务。`shell_id` 交给 `bash_output` 读输出、`kill_shell` 结束；其中的数字 `session_id` 交给 `write_stdin`。',
    '开始一段终端相关工作时先调用它，看清有哪些终端再用 `shell_exec` 指定 `session_id`。'
  ].join('\n'),
  parameters: [],
  run(args, ctx) {
    return runShellSessionList(args, ctx.workspace)
  }
}
