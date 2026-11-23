import { runGit } from './runner'
import type { GitCommit, GitCommitDetail, GitFileChange, GitLogResult } from '../../../shared/git'

/**
 * 历史读取。
 *
 * 输出用 `-z` 分条、字段用 US（0x1f）分隔，避开提交信息里的空格与换行：
 *   哈希 US 作者 US 邮箱 US 作者时间 US parents US 标题
 * `--topo-order` 保证父子顺序，供拓扑图连线。
 */

const US = '\u001f'

const LOG_FORMAT = ['%H', '%an', '%ae', '%at', '%P', '%s'].join(US)
const DETAIL_FORMAT = ['%H', '%an', '%ae', '%at', '%cn', '%ct', '%P', '%s'].join(US)

export interface LogOptions {
  limit?: number
  skip?: number
  /** 只看某个文件的提交。 */
  rel?: string
  /** 从某个提交开始（默认 HEAD）。 */
  ref?: string
}

export function parseLog(zOutput: string): GitCommit[] {
  return zOutput
    .split('\0')
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const fields = record.split(US)
      const parents = (fields[4] || '').trim()
      return {
        oid: fields[0] || '',
        author: fields[1] || '',
        authorMail: fields[2] || '',
        authorTime: Number(fields[3] || 0) * 1000,
        summary: fields[5] || '',
        merge: parents.split(/\s+/).filter(Boolean).length > 1
      } satisfies GitCommit
    })
    .filter((commit) => commit.oid)
}

export async function gitLog(root: string, opts: LogOptions = {}): Promise<GitLogResult> {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 200)
  const skip = Math.max(opts.skip ?? 0, 0)
  const args = [
    '-c',
    'core.quotepath=false',
    'log',
    '--topo-order',
    `--format=${LOG_FORMAT}`,
    '-z',
    `--max-count=${limit + 1}`
  ]
  if (skip > 0) args.push(`--skip=${skip}`)
  if (opts.ref) args.push(opts.ref)
  if (opts.rel) args.push('--', opts.rel)

  try {
    const { stdout } = await runGit(root, args, { readonly: true })
    const all = parseLog(stdout)
    const hasMore = all.length > limit
    return { ok: true, commits: hasMore ? all.slice(0, limit) : all, hasMore }
  } catch (err) {
    // 空仓库：`git log` 会因为 HEAD 没有提交而失败，这不是故障。
    const message = err instanceof Error ? err.message : String(err)
    if (/does not have any commits yet|unknown revision|bad object|bad revision/i.test(message)) {
      return { ok: true, commits: [], hasMore: false }
    }
    return { ok: false, error: message, commits: [], hasMore: false }
  }
}

/** 解析 `--numstat`/`--name-status` 输出，合成文件列表。 */
export function parseCommitFiles(nameStatus: string, numstat: string): GitFileChange[] {
  const stats = new Map<string, { additions: number; deletions: number; binary: boolean }>()
  for (const line of numstat.split('\n')) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const [add, del, ...rest] = parts
    // 重命名在 numstat 里是 `old => new` 或带花括号的压缩写法，统一取目标路径。
    const rawPath = rest.join('\t')
    const rel = normalizeRenamePath(rawPath)
    stats.set(rel, {
      additions: add === '-' ? 0 : Number(add) || 0,
      deletions: del === '-' ? 0 : Number(del) || 0,
      binary: add === '-' && del === '-'
    })
  }

  const files: GitFileChange[] = []
  for (const line of nameStatus.split('\n')) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const status = parts[0] || 'M'
    const rawPath = parts.slice(1).join('\t')
    if (!rawPath) continue
    const rel = normalizeRenamePath(rawPath)
    const stat = stats.get(rel)
    files.push({
      rel,
      status: status.charAt(0),
      additions: stat?.additions ?? 0,
      deletions: stat?.deletions ?? 0,
      binary: stat?.binary ?? false
    })
  }
  return files
}

/** `dir/{old => new}/file`、`old => new` 两种重命名写法都归到新路径。 */
function normalizeRenamePath(rawPath: string): string {
  const path = rawPath.replace(/\t/g, '')
  const brace = path.match(/^(.*)\{(.*) => (.*)\}(.*)$/)
  if (brace) {
    return `${brace[1]}${brace[3]}${brace[4]}`.replace(/\/+/g, '/')
  }
  const arrow = path.match(/^(.*) => (.*)$/)
  if (arrow) return arrow[2]
  return path
}

export async function gitCommitDetail(root: string, oid: string): Promise<GitCommitDetail> {
  if (!oid) return { ok: false, error: '缺少提交哈希' }
  try {
    const meta = await runGit(
      root,
      ['-c', 'core.quotepath=false', 'show', '-s', `--format=${DETAIL_FORMAT}`, oid],
      { readonly: true }
    )
    const fields = meta.stdout.trim().split(US)
    const numstat = await runGit(
      root,
      ['-c', 'core.quotepath=false', 'show', '--numstat', '--format=', '--find-renames', oid],
      { readonly: true }
    )
    const nameStatus = await runGit(
      root,
      ['-c', 'core.quotepath=false', 'show', '--name-status', '--format=', '--find-renames', oid],
      { readonly: true }
    )
    const body = await runGit(root, ['show', '-s', '--format=%B', oid], { readonly: true })

    const files = parseCommitFiles(nameStatus.stdout, numstat.stdout)
    return {
      ok: true,
      oid: fields[0] || oid,
      author: fields[1] || '',
      authorMail: fields[2] || '',
      authorTime: Number(fields[3] || 0) * 1000,
      committer: fields[4] || '',
      committerTime: Number(fields[5] || 0) * 1000,
      parents: (fields[6] || '').split(/\s+/).filter(Boolean),
      summary: fields[7] || '',
      body: body.stdout.replace(/\s+$/, ''),
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0)
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
