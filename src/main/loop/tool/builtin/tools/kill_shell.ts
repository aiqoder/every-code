import type { BuiltinToolDefinition } from '../../types'
import { runKillShell } from '../lib/shell'

export const killShellTool: BuiltinToolDefinition = {
  name: 'kill_shell',
  version: '1.0.0',
  description:
    '结束一个后台 shell，连同它拉起的整棵进程树（npm run dev 下的 node 会被一起带走，端口随之释放）。已经结束的任务会直接返回状态，不重复杀',
  parameters: [
    {
      name: 'shell_id',
      type: 'string',
      description: '要结束的后台 shell id（形如 bash_1）',
      required: true
    }
  ],
  run(args, ctx) {
    return runKillShell(args, ctx.workspace)
  }
}
