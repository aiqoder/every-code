import type { BuiltinToolDefinition } from '../../types'
import { runEdit } from '../lib/edit'

export const editTool: BuiltinToolDefinition = {
  name: 'edit',
  version: '1.0.0',
  description:
    '按原文精确替换。oldText 必须唯一；多段替换把 JSON 数组放在 edits，元素为 {oldText,newText}。模糊匹配只放宽引号、空白和 Unicode 归一化',
  parameters: [
    { name: 'path', type: 'string', description: '要修改的文件路径', required: true },
    {
      name: 'oldText',
      type: 'string',
      description: '要替换的原文。与 edits 二选一',
      required: false
    },
    { name: 'newText', type: 'string', description: '替换后的文本', required: false },
    {
      name: 'edits',
      type: 'string',
      description: '多段替换的 JSON 数组，每项含 oldText 与 newText。与 oldText 二选一',
      required: false
    }
  ],
  run(args, ctx) {
    return runEdit(args, ctx.workspace)
  }
}
