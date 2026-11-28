import type { BuiltinToolDefinition } from '../../types'
import { runWriteStdin } from '../lib/shell'

export const writeStdinTool: BuiltinToolDefinition = {
  name: 'write_stdin',
  version: '1.0.0',
  description: '向仍在运行的 shell_exec 会话写入标准输入，或在不写入时轮询输出',
  parameters: [
    {
      name: 'session_id',
      type: 'integer',
      description: 'shell_exec 返回的会话编号',
      required: true
    },
    {
      name: 'chars',
      type: 'string',
      description: '写入标准输入的文本。为空则只轮询输出',
      required: false
    },
    { name: 'yield_time_ms', type: 'integer', description: '等待输出的毫秒数', required: false },
    {
      name: 'max_output_tokens',
      type: 'integer',
      description: '本次输出的 token 上限，默认 10000',
      required: false
    }
  ],
  run(args, ctx) {
    return runWriteStdin(args, ctx.workspace)
  }
}
