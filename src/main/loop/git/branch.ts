import { runGit } from './runner'
import type { GitBranch, GitBranchListResult, GitMutationResult } from '../../../shared/git'

/**
 * 分支管理。
 *
 * 用 `for-each-ref` 一次拿全量分支信息（含上游与领先/落后），
 * 避免每个分支跑一次 rev-list。当前分支靠 `%(HEAD)` 的 `*` 标记识别。
 */

const US = '\u001f'
const BRANCH_FORMAT = [
  '%(refname)',
  '%(refname:short)',
  '%(objectname:short)',
  '%(upstream:short)',
  '%(HEAD)',
  '%(contents:subject)',
  '%(upstream:track,nobracket)'
].join(US)

/** `[ahead 2, behind 1]` 去掉括号后的形式。 */
function parseTrack(track: string): { ahead: number; behind: number } {
  let ahead = 0
  let behind = 0
  for (const part of track.split(',')) {
    const text = part.trim()
    if (text.startsWith('ahead ')) ahead = Number(text.slice(6)) || 0
    if (text.startsWith('behind ')) behind = Number(text.slice(7)) || 0
  }
  return { ahead, behind }
}

export function parseBranches(text: string): GitBranch[] {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      // 远程的 origin/HEAD 只是指向默认分支的别名，短名会退化成 `origin`，
      // 所以必须在 refname 上过滤，不能按短名过滤。
      .filter((line) => !line.split(US)[0]?.endsWith('/HEAD'))
      .map((line) => {
        const [refname, name, oid, upstream, headMark, subject, track] = line.split(US)
        // 远程与否只看 refname 前缀，不看名字里有没有斜杠：
        // feature/xxx 这类本地分支同样带斜杠，用名字判断会把当前分支误杀。
        const isRemote = (refname || '').startsWith('refs/remotes/')
        const counts = parseTrack(track || '')
        return {
          name: name || '',
          current: (headMark || '').trim() === '*',
          remote: isRemote,
          upstream: upstream || undefined,
          oid: oid || undefined,
          subject: subject || undefined,
          ahead: counts.ahead,
          behind: counts.behind
        } satisfies GitBranch
      })
      .filter((branch) => !!branch.name)
  )
}

export async function listBranches(root: string): Promise<GitBranchListResult> {
  try {
    const { stdout } = await runGit(
      root,
      [
        'for-each-ref',
        `--format=${BRANCH_FORMAT}`,
        '--sort=-committerdate',
        'refs/heads',
        'refs/remotes'
      ],
      { readonly: true }
    )
    const branches = parseBranches(stdout)

    let head: string | undefined
    let detached = false
    try {
      const headOut = await runGit(root, ['rev-parse', '--short', 'HEAD'], { readonly: true })
      head = headOut.stdout.trim() || undefined
    } catch {
      head = undefined
    }
    try {
      const sym = await runGit(root, ['symbolic-ref', '-q', 'HEAD'], { readonly: true })
      detached = !sym.stdout.trim()
    } catch {
      detached = true
    }

    let remotes: string[] = []
    try {
      const remoteOut = await runGit(root, ['remote'], { readonly: true })
      remotes = remoteOut.stdout
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    } catch {
      remotes = []
    }

    return { ok: true, branches, head, detached, remotes }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      branches: [],
      detached: false,
      remotes: []
    }
  }
}

export type BranchAction =
  | { action: 'create'; name: string; from?: string; checkout?: boolean }
  | { action: 'switch'; name: string }
  | { action: 'rename'; name: string; to: string }
  | { action: 'delete'; name: string; force?: boolean }
  | { action: 'set-upstream'; name: string; upstream: string }

export async function branchOp(root: string, op: BranchAction): Promise<GitMutationResult> {
  try {
    switch (op.action) {
      case 'create': {
        if (!op.name.trim()) return { ok: false, error: '分支名不能为空' }
        const args =
          op.checkout === false
            ? ['branch', op.name, ...(op.from ? [op.from] : [])]
            : ['switch', '-c', op.name, ...(op.from ? [op.from] : [])]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'switch': {
        const args = ['switch', op.name]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'rename': {
        if (!op.to.trim()) return { ok: false, error: '新分支名不能为空' }
        const args = ['branch', '-m', op.name, op.to]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'delete': {
        const args = ['branch', op.force ? '-D' : '-d', op.name]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'set-upstream': {
        const args = ['branch', '--set-upstream-to', op.upstream, op.name]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      default:
        return { ok: false, error: '不支持的分支操作' }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
