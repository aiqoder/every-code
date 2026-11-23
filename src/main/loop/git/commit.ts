import { rmSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { backupWorktree } from './guard'
import { trackedOf } from './repo'
import { runGit } from './runner'
import type { GitCommitInput, GitMutationResult } from '../../../shared/git'

/**
 * 提交与工作区写操作。
 *
 * 命令一律走参数数组；路径以 `--` 收尾隔开，避免把文件名里的 -x 当选项。
 */

function fail(err: unknown, command?: string): GitMutationResult {
  const message = err instanceof Error ? err.message : String(err)
  return { ok: false, error: message, command }
}

function show(args: string[]): string {
  return `git ${args.join(' ')}`
}

/** 暂存指定路径。`-A` 让删除也被 stage，而不只是修改和新增。 */
export async function stageFiles(root: string, rels: string[]): Promise<GitMutationResult> {
  const list = rels.filter(Boolean)
  if (!list.length) return { ok: false, error: '没有选择文件' }
  const args = ['add', '-A', '--', ...list]
  try {
    const { stdout, stderr } = await runGit(root, args)
    return { ok: true, command: show(args), output: (stdout + stderr).trim() || undefined }
  } catch (err) {
    return fail(err, show(args))
  }
}

/** 取消暂存。有 HEAD 用 restore --staged；空仓库退回 `rm --cached`。 */
export async function unstageFiles(root: string, rels: string[]): Promise<GitMutationResult> {
  const list = rels.filter(Boolean)
  if (!list.length) return { ok: false, error: '没有选择文件' }

  const restore = ['restore', '--staged', '--', ...list]
  try {
    const { stdout, stderr } = await runGit(root, restore)
    return { ok: true, command: show(restore), output: (stdout + stderr).trim() || undefined }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 还没有第一个提交时 restore --staged 会失败，只能从 index 里删掉。
    if (!/HEAD|ambiguous|unknown revision|does not have any commits/i.test(message)) {
      return fail(err, show(restore))
    }
    const rmArgs = ['rm', '--cached', '-r', '--force', '--', ...list]
    try {
      const { stdout, stderr } = await runGit(root, rmArgs)
      return { ok: true, command: show(rmArgs), output: (stdout + stderr).trim() || undefined }
    } catch (inner) {
      return fail(inner, show(rmArgs))
    }
  }
}

/**
 * 丢弃工作区修改。
 *
 * - 已跟踪文件：restore --worktree 回退到 index 内容；想连 index 一起回退由调用方先 unstage。
 * - 未跟踪文件：物理删除（必须在 root 内，防止 ../ 逃逸）。
 * 两种都先做 stash create 备份，失败也不阻断，但会把 backup 结果带回 UI。
 */
export async function discardFiles(root: string, rels: string[]): Promise<GitMutationResult> {
  const list = rels.filter(Boolean)
  if (!list.length) return { ok: false, error: '没有选择文件' }

  // 已跟踪 / 未跟踪必须分开处理：前者回退内容，后者物理删除。
  // 这里先查清楚，绝不对已跟踪文件走删除分支。
  const tracked = await trackedOf(root, list)
  const untracked = list.filter((rel) => !tracked.has(rel))

  const backup = await backupWorktree(root, 'discard')
  const notes: string[] = []
  if (backup.ok && backup.ref) notes.push(`已备份：${backup.ref}`)
  else if (!backup.ok) notes.push('警告：本次未能生成备份引用')

  let trackedFailed: string | null = null
  if (list.length - untracked.length > 0) {
    const args = ['restore', '--worktree', '--', ...list]
    try {
      const { stdout, stderr } = await runGit(root, args)
      notes.push((stdout + stderr).trim())
    } catch (err) {
      trackedFailed = err instanceof Error ? err.message : String(err)
    }
  }

  // 未跟踪文件走物理删除；只删确实存在且落在 root 内的路径。
  let removed = 0
  for (const rel of untracked) {
    const abs = resolve(root, rel)
    const rootAbs = resolve(root)
    if (!abs.startsWith(rootAbs + '/') && abs !== rootAbs) continue
    try {
      const stat = statSync(abs)
      if (!stat.isFile()) continue
      rmSync(abs, { force: true })
      removed += 1
      // 清掉可能留下的空目录链。
      pruneEmptyDirs(dirname(abs), rootAbs)
    } catch {
      // 不存在或没有权限：忽略，交给最后的汇总提示。
    }
  }
  if (removed > 0) notes.push(`已删除 ${removed} 个未跟踪文件`)

  const ok = !trackedFailed
  return {
    ok,
    error: ok ? undefined : trackedFailed || '丢弃失败',
    command: `git restore --worktree -- ${list.join(' ')}`,
    output: notes.filter(Boolean).join('\n') || undefined
  }
}

/** 从文件所在目录往上删空目录，遇到非空或到达根就停。 */
function pruneEmptyDirs(from: string, rootAbs: string): void {
  let dir = from
  while (dir.startsWith(rootAbs) && dir !== rootAbs) {
    try {
      rmSync(dir, { recursive: false })
    } catch {
      // 目录非空或有隐藏文件：停。
      return
    }
    dir = dirname(dir)
  }
}

/** 提交。hooks 的 stdout/stderr 原样带回，失败不吞。 */
export async function commit(root: string, input: GitCommitInput): Promise<GitMutationResult> {
  const message = (input.message || '').trim()
  if (!message) return { ok: false, error: '提交信息不能为空' }

  const args = ['commit', '-m', message]
  if (input.amend) args.push('--amend')
  if (input.signoff) args.push('--signoff')
  if (input.allowEmpty) args.push('--allow-empty')

  try {
    const { stdout, stderr } = await runGit(root, args, { timeout: 120_000 })
    const output = [stdout, stderr].filter(Boolean).join('\n').trim()
    let oid: string | undefined
    try {
      const head = await runGit(root, ['rev-parse', 'HEAD'], { readonly: true })
      oid = head.stdout.trim() || undefined
    } catch {
      oid = undefined
    }
    return { ok: true, command: show(args), output: output || undefined, oid }
  } catch (err) {
    return fail(err, show(args))
  }
}
