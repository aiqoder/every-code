import { runGit } from './runner'
import type { GitMutationResult, GitStashEntry, GitStashListResult } from '../../../shared/git'

/**
 * 储藏。输出用 US 分隔字段、换行分隔条目：
 *   stash@{n} US 提交信息 US 时间戳 US 所在分支
 * 不用 `%gd` 做键，索引以 list 顺序为准，避免 -z 与格式串混用。
 */

const US = '\u001f'
const STASH_FORMAT = ['%gd', '%s', '%ct', '%(describe:tags)'].join(US)

export function parseStashList(text: string): GitStashEntry[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [ref, message, time] = line.split(US)
      const index = Number((ref || '').match(/\{(\d+)\}/)?.[1] ?? 0)
      return {
        index,
        ref: ref || `stash@{${index}}`,
        message: message || '',
        time: Number(time || 0) * 1000
      } satisfies GitStashEntry
    })
}

/** `WIP on main: abc` 这类信息里带分支名，单独抽出来给 UI 分组。 */
function branchOf(message: string): string | undefined {
  const match = message.match(/^(?:WIP on|On)\s+([^:]+):/)
  return match ? match[1].trim() : undefined
}

export async function listStash(root: string): Promise<GitStashListResult> {
  try {
    const { stdout } = await runGit(root, ['stash', 'list', `--format=${STASH_FORMAT}`], {
      readonly: true
    })
    const entries = parseStashList(stdout).map((entry) => ({
      ...entry,
      branch: branchOf(entry.message)
    }))
    return { ok: true, entries }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), entries: [] }
  }
}

export type StashAction =
  | { action: 'save'; message?: string; includeUntracked?: boolean }
  | { action: 'apply'; index: number }
  | { action: 'pop'; index: number }
  | { action: 'drop'; index: number }
  | { action: 'clear' }

export async function stashOp(root: string, op: StashAction): Promise<GitMutationResult> {
  try {
    switch (op.action) {
      case 'save': {
        const args = ['stash', 'push']
        if (op.includeUntracked !== false) args.push('--include-untracked')
        args.push('-m', (op.message || '').trim() || `stash ${new Date().toLocaleString()}`)
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'apply':
      case 'pop':
      case 'drop': {
        const args = ['stash', op.action, `stash@{${op.index}}`]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'clear': {
        const args = ['stash', 'clear']
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      default:
        return { ok: false, error: '不支持的储藏操作' }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
