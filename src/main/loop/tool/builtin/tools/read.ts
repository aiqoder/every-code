import type { BuiltinToolDefinition } from '../../types'
import { runRead } from '../lib/read'

export const readTool: BuiltinToolDefinition = {
  name: 'read',
  version: '1.0.0',
  description: '读取工作目录里的文件。默认最多返回 2000 行或 50KB，可用 offset 继续读',
  parameters: [
    {
      name: 'path',
      type: 'string',
      description: '文件路径，相对工作目录或绝对路径',
      required: true
    },
    { name: 'offset', type: 'integer', description: '从 1 起的起始行号', required: false },
    { name: 'limit', type: 'integer', description: '最多读取的行数', required: false }
  ],
  run(args, ctx) {
    return runRead(args, ctx.workspace)
  }
}
