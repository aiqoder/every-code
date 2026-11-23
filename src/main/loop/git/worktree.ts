import { existsSync, realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { runGit } from './runner'
import type { GitMutationResult, GitWorktree, GitWorktreeListResult } from '../../../shared/git'

/**
 * 工作区（git worktree）。
 *
 * 一个仓库可以挂多个工作区，每个工作区占一条分支；被占用的分支既不能删除也不能
 * 改名，所以分支面板需要知道「哪个分支被哪个工作区占着」。
 * 解析用 `git worktree list --porcelain`：字段一行一个，块之间空行分隔。
 */

/** 路径归一：能 realpath 就用真实路径，避免 /var 与 /private/var 这类别名比对不上。 */
function canon(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

export function parseWorktrees(text: string, root: string): GitWorktree[] {
  const rootPath = canon(root)
  const blocks = text
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)

  const items: (GitWorktree | null)[] = blocks.map((block, index) => {
    let path = ''
    let head: string | undefined
    let branch: string | undefined
    let bare = false
    let detached = false
    let locked: string | undefined
    let prunable = false

    for (const line of block.split(/\r?\n/)) {
      const space = line.indexOf(' ')
      const key = space < 0 ? line : line.slice(0, space)
      const value = space < 0 ? '' : line.slice(space + 1).trim()
      switch (key) {
        case 'worktree':
          path = value
          break
        case 'HEAD':
          head = value || undefined
          break
        case 'branch':
          // refs/heads/feature/x → feature/x
          branch = value.replace(/^refs\/heads\//, '') || undefined
          break
        case 'bare':
          bare = true
          break
        case 'detached':
          detached = true
          break
        case 'locked':
          locked = value || '已锁定'
          break
        case 'prunable':
          prunable = true
          break
        default:
          break
      }
    }

    if (!path) return null
    // 第一块永远是主工作区（仓库根），其余都是挂出去的。
    const main = index === 0 || canon(path) === rootPath
    return {
      path,
      name: basename(path) || path,
      head,
      branch,
      detached,
      bare,
      locked,
      prunable,
      main,
      exists: existsSync(path)
    } satisfies GitWorktree
  })

  return items.filter((item): item is GitWorktree => item !== null)
}

export async function listWorktrees(root: string): Promise<GitWorktreeListResult> {
  try {
    const { stdout } = await runGit(root, ['worktree', 'list', '--porcelain'], {
      readonly: true
    })
    return { ok: true, worktrees: parseWorktrees(stdout, root), root }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      worktrees: [],
      root
    }
  }
}

export type WorktreeAction =
  { action: 'remove'; path: string; force?: boolean } | { action: 'prune' }

export async function worktreeOp(root: string, op: WorktreeAction): Promise<GitMutationResult> {
  try {
    if (op.action === 'prune') {
      const { stdout, stderr } = await runGit(root, ['worktree', 'prune'])
      return {
        ok: true,
        command: 'git worktree prune',
        output: (stdout + stderr).trim() || undefined
      }
    }

    const target = canon(String(op.path || ''))
    if (!target) return { ok: false, error: '缺少工作区路径' }

    // 只允许操作 git 自己登记过的工作区，避免这条通道变成任意路径删除。
    const listed = await listWorktrees(root)
    if (!listed.ok) return { ok: false, error: listed.error || '读取工作区列表失败' }
    const entry = listed.worktrees.find((item) => canon(item.path) === target)
    if (!entry) {
      return { ok: false, error: 'git 里没有这个工作区的登记，可先执行「清理失效工作区」' }
    }
    if (entry.main) return { ok: false, error: '这是主工作区（仓库根目录），不能移除' }

    // 目录已经不在了：只剩一条登记，用 prune 清掉即可。
    if (!entry.exists) {
      const { stdout, stderr } = await runGit(root, ['worktree', 'prune'])
      return {
        ok: true,
        command: 'git worktree prune',
        output: (stdout + stderr).trim() || undefined
      }
    }

    const args = ['worktree', 'remove', ...(op.force ? ['--force'] : []), entry.path]
    const { stdout, stderr } = await runGit(root, args)
    return {
      ok: true,
      command: `git ${args.join(' ')}`,
      output: (stdout + stderr).trim() || undefined
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
