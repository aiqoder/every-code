import * as fs from 'fs'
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

/**
 * 严格版路径解析：结果必须落在工作目录内，越界（`../`、绝对路径指向外部、
 * 软链逃逸）直接抛错。
 *
 * read/write 用宽松版（允许绝对路径），但 shell_file 的本地读写是「把用户的
 * 工作目录当作唯一可信根」，不能让模型借 SFTP 把任意本地文件传走或覆盖。
 */
export function resolveWorkspacePathStrict(workspace: string, input?: unknown): string {
  const root = String(workspace || '').trim()
  if (!root) throw new Error('工作目录路径不能为空')
  const rootAbs = path.resolve(root)
  const rel = String(input ?? '').trim()
  if (!rel) throw new Error('local_path 不能为空')
  const abs = path.resolve(rootAbs, path.isAbsolute(rel) ? rel : rel)

  const relative = path.relative(rootAbs, abs)
  const escapes =
    relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
  if (escapes) throw new Error(`本地路径越界：${rel} 不在工作目录内`)

  // 软链防逃逸：父目录（或目标本身）若存在，用 realpath 再比一次。
  const probe = fs.existsSync(abs) ? abs : path.dirname(abs)
  try {
    const realRoot = fs.realpathSync(rootAbs)
    const realProbe = fs.existsSync(probe) ? fs.realpathSync(probe) : probe
    const realRelative = path.relative(realRoot, realProbe)
    if (
      realRelative === '..' ||
      realRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(realRelative)
    ) {
      throw new Error(`本地路径越界：${rel} 经软链解析后不在工作目录内`)
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('本地路径越界')) throw err
    // realpath 失败（父目录还不存在）：交给后续文件操作自己报错
  }

  return abs
}
