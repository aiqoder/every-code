import type { BuiltinToolDefinition } from '../../types'
import { runBashOutput } from '../lib/shell'

export const bashOutputTool: BuiltinToolDefinition = {
  name: 'bash_output',
  version: '1.0.0',
  description:
    '读取后台 shell 的当前输出（不等待）。shell_exec 返回 task_id/shell_id 后，用它查看进度或取最终结果；任务结束后 30 分钟内仍可读，之后会被清理。正常运行中的任务不要写循环轮询',
  parameters: [
    {
      name: 'shell_id',
      type: 'string',
      description: 'shell_exec 返回的 shell_id（形如 bash_1）',
      required: true
    },
    {
      name: 'filter',
      type: 'string',
      description: '可选正则，只保留匹配的行（忽略大小写）',
      required: false
    }
  ],
  run(args, ctx) {
    return runBashOutput(args, ctx.workspace)
  }
}
