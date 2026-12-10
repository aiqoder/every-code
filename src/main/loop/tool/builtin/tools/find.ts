import type { BuiltinToolDefinition } from '../../types'
import { runFind } from '../lib/search'

export const findTool: BuiltinToolDefinition = {
  name: 'find',
  version: '1.0.0',
  description:
    '按文件名递归查找：可写 glob（*.vue、src/**/*.ts），也可只写名字片段（config、user.service.ts）',
  parameters: [
    {
      name: 'pattern',
      type: 'string',
      description: '文件名或片段，支持 glob 通配符，如 *.vue、config',
      required: true
    },
    { name: 'path', type: 'string', description: '搜索起点，默认工作目录', required: false },
    { name: 'limit', type: 'integer', description: '最多返回条数，默认 1000', required: false }
  ],
  run(args, ctx) {
    return runFind(args, ctx.workspace)
  }
}
