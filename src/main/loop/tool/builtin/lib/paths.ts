import * as path from 'path'

export interface WorkspacePaths {
  /** 把工具入参里的路径解析成绝对路径；空串或 '.' 指工作目录本身。 */
  resolveWorkspacePath(input?: unknown): string
  /** 反向换算成相对工作目录的路径，越界时原样返回绝对路径。 */
  workspaceRelative(abs: string): string
}

export function createPaths(workspace: string): WorkspacePaths {
  const root = String(workspace || '').trim()

  function resolveWorkspacePath(input?: unknown): string {
    if (!root) throw new Error('工作目录路径不能为空')
    const rel = String(input ?? '').trim()
    if (!rel || rel === '.') return path.resolve(root)
    const full = path.isAbsolute(rel) ? rel : path.join(root, rel)
    return path.resolve(full)
  }

  function workspaceRelative(abs: string): string {
    if (!root) return abs
    const rel = path.relative(path.resolve(root), abs)
    if (!rel || rel.startsWith('..')) return abs
    return rel.split('\\').join('/')
  }

  return { resolveWorkspacePath, workspaceRelative }
}
