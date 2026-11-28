import type { BuiltinToolDefinition } from '../../types'
import { runFind } from '../lib/search'

export const findTool: BuiltinToolDefinition = {
  name: 'find',
  version: '1.0.0',
  description: '按名称查找文件。优先用 fd，没有时退回目录遍历',
  parameters: [
    { name: 'pattern', type: 'string', description: '文件名 glob，如 *.vue', required: true },
    { name: 'path', type: 'string', description: '搜索起点，默认工作目录', required: false },
    { name: 'limit', type: 'integer', description: '最多返回条数，默认 1000', required: false }
  ],
  run(args, ctx) {
    return runFind(args, ctx.workspace)
  }
}
