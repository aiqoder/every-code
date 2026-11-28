import type { BuiltinToolDefinition } from '../../types'
import { runWrite } from '../lib/write'

export const writeTool: BuiltinToolDefinition = {
  name: 'write',
  version: '1.0.0',
  description: '写入或覆盖文件，必要时创建父目录',
  parameters: [
    {
      name: 'path',
      type: 'string',
      description: '文件路径，相对工作目录或绝对路径',
      required: true
    },
    { name: 'content', type: 'string', description: '写入的全文', required: true }
  ],
  run(args, ctx) {
    return runWrite(args, ctx.workspace)
  }
}
