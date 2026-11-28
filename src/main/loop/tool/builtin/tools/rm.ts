import type { BuiltinToolDefinition } from '../../types'
import { runRemove } from '../lib/remove'

/**
 * 删除文件/目录的专用工具。比 shell 的 rm 更可控：
 * 系统目录、家目录、工作目录本身会被拒绝，目录要显式 recursive。
 */
export const rmTool: BuiltinToolDefinition = {
  name: 'rm',
  version: '1.0.0',
  description:
    '删除文件或目录。删除目录必须显式 recursive=true；软链接只删链接本身。系统目录、用户主目录及其敏感子目录、当前工作目录本身会被拒绝。删除文件优先用它，不要用 shell 里的 rm',
  parameters: [
    {
      name: 'path',
      type: 'string',
      description: '要删除的文件或目录，相对工作目录或绝对路径',
      required: true
    },
    {
      name: 'recursive',
      type: 'boolean',
      description: '删除目录时必须为 true；删除文件不需要',
      required: false
    }
  ],
  run(args, ctx) {
    return runRemove(args, ctx.workspace)
  }
}
