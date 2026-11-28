import type { BuiltinToolDefinition } from '../../types'
import { runGrep } from '../lib/search'

export const grepTool: BuiltinToolDefinition = {
  name: 'grep',
  version: '1.0.0',
  description: '按内容搜索文件。优先用 rg，没有时退回目录遍历',
  parameters: [
    { name: 'pattern', type: 'string', description: '搜索内容，默认按正则', required: true },
    { name: 'path', type: 'string', description: '搜索起点，默认工作目录', required: false },
    { name: 'glob', type: 'string', description: '文件名过滤，如 *.ts', required: false },
    { name: 'ignoreCase', type: 'boolean', description: '忽略大小写', required: false },
    { name: 'literal', type: 'boolean', description: '按字面量而不是正则', required: false },
    { name: 'context', type: 'integer', description: '匹配行前后的上下文行数', required: false },
    { name: 'limit', type: 'integer', description: '最多返回条数，默认 100', required: false }
  ],
  run(args, ctx) {
    return runGrep(args, ctx.workspace)
  }
}
