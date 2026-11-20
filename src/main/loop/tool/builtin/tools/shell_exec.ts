import type { BuiltinToolDefinition } from '../../types'
import { runShellExec } from '../lib/shell'

export const shellExecTool: BuiltinToolDefinition = {
  name: 'shell_exec',
  description:
    '在工作目录执行命令。命令未结束时返回 session_id，可再用 write_stdin 继续交互。拒绝提权、关机和写磁盘设备；删除文件请用 rm 工具而不是 rm 命令',
  parameters: [
    { name: 'command', type: 'string', description: '要执行的命令', required: true },
    {
      name: 'cwd',
      type: 'string',
      description: '工作目录内的相对路径，默认当前工作目录',
      required: false
    },
    {
      name: 'yield_time_ms',
      type: 'integer',
      description: '等待输出的毫秒数，默认 10000，范围 250 到 30000',
      required: false
    },
    {
      name: 'max_output_tokens',
      type: 'integer',
      description: '保留参数。输出上限按默认 10000 token 截断',
      required: false
    },
    {
      name: 'timeout',
      type: 'integer',
      description: '秒。大于 0 时到点结束进程，最长 120',
      required: false
    }
  ],
  run(args, ctx) {
    return runShellExec(args, ctx.workspace)
  }
}
