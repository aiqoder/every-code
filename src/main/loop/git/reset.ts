import { backupHead } from './guard'
import { runGit } from './runner'
import type { GitMutationResult } from '../../../shared/git'

/**
 * 历史改写类动作：reset / revert。
 *
 * 只有 hard 会真的丢工作区内容，所以在它之前强制留备份引用；
 * soft/mixed 只动 HEAD 与 index，工作区文件原样保留，不需要备份。
 */

export type ResetMode = 'soft' | 'mixed' | 'hard'

export interface ResetOptions {
  mode: ResetMode
  /** 目标提交；默认 HEAD 本身（用于把 index 一起清掉）。 */
  target?: string
}

export async function resetOp(root: string, opts: ResetOptions): Promise<GitMutationResult> {
  const mode = opts.mode === 'soft' || opts.mode === 'hard' ? opts.mode : 'mixed'
  const target = (opts.target || 'HEAD').trim()

  let backupNote: string | undefined
  if (mode === 'hard') {
    const backup = await backupHead(root, 'reset-hard')
    backupNote = backup.ref ? `已备份当前 HEAD 到 ${backup.ref}` : '警告：未能生成备份引用'
  }

  const args = [
    'reset',
    mode === 'mixed' ? '--mixed' : mode === 'soft' ? '--soft' : '--hard',
    target
  ]
  try {
    const { stdout, stderr } = await runGit(root, args)
    return {
      ok: true,
      command: `git ${args.join(' ')}`,
      output: [backupNote, (stdout + stderr).trim()].filter(Boolean).join('\n') || undefined
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      command: `git ${args.join(' ')}`,
      output: backupNote
    }
  }
}

/** 反向提交。默认 --no-edit，避免拉起编辑器卡住主进程。 */
export async function revertOp(root: string, oid: string): Promise<GitMutationResult> {
  if (!oid) return { ok: false, error: '缺少提交哈希' }
  const args = ['revert', '--no-edit', oid]
  try {
    const { stdout, stderr } = await runGit(root, args, { allowExitCodes: [1] })
    return {
      ok: true,
      command: `git ${args.join(' ')}`,
      output: (stdout + stderr).trim() || undefined
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      command: `git ${args.join(' ')}`
    }
  }
}
