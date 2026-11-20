import * as fs from 'fs/promises'
import * as path from 'path'
import { createPaths } from './paths'
import { assertDeletable, RMDeniedPrefix } from './rmGuard'

/**
 * 删除文件或目录。
 *
 * 与 shell 的 rm 相比多做四件事：
 *  1. 删之前过一遍路径保护（系统目录、家目录、工作目录本身与祖先、.git）；
 *  2. 解析真实路径再复查一次，防止父目录是软链接时绕过保护；
 *  3. 目录必须显式 recursive=true，避免误删整棵树；
 *  4. 删软链接只删链接本身，不跟进去。
 */

export interface RemoveResult {
  removed: true
  path: string
  type: 'file' | 'dir' | 'symlink' | 'other'
}

export async function runRemove(raw: Record<string, unknown>, workspace: string): Promise<string> {
  const paths = createPaths(workspace)
  const workspaceReal = await realpathOrEmpty(workspace)
  let target: string
  try {
    target = paths.resolveWorkspacePath(raw.path)
    target = assertDeletable(target, workspace, { workspaceReal })
  } catch (err) {
    throw new Error(RMDeniedPrefix + errorText(err), { cause: err })
  }

  const recursive = toBool(raw.recursive)
  let info
  try {
    info = await fs.lstat(target)
  } catch {
    throw new Error(`路径不存在：${paths.workspaceRelative(target)}`)
  }

  const type: RemoveResult['type'] = info.isSymbolicLink()
    ? 'symlink'
    : info.isDirectory()
      ? 'dir'
      : info.isFile()
        ? 'file'
        : 'other'

  if (type === 'dir' && !recursive) {
    throw new Error(
      `目标是目录，需要显式 recursive=true 才能删除：${paths.workspaceRelative(target)}`
    )
  }

  // 软链接本身不跟；其它类型解析父目录的真实路径再复查一次，
  // 这样「工作目录里有指向 /usr 的软链接」也不会被绕过。
  if (type !== 'symlink') {
    let real: string | null = null
    try {
      real = path.join(await fs.realpath(path.dirname(target)), path.basename(target))
    } catch {
      // 父目录读不到时交给 fs.rm 报错，不在这里提前失败
    }
    if (real) {
      try {
        assertDeletable(real, workspace, { workspaceReal })
      } catch (err) {
        throw new Error(RMDeniedPrefix + errorText(err), { cause: err })
      }
    }
  }

  try {
    await fs.rm(target, { recursive: type === 'dir', force: false, maxRetries: 2 })
  } catch (err) {
    throw new Error(`删除失败：${errorText(err)}`, { cause: err })
  }

  const result: RemoveResult = {
    removed: true,
    path: paths.workspaceRelative(target),
    type
  }
  return JSON.stringify(result)
}

function toBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true'
  return false
}

async function realpathOrEmpty(target: string): Promise<string> {
  try {
    return await fs.realpath(target)
  } catch {
    return ''
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
