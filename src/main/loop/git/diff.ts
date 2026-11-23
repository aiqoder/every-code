import { runGit } from './runner'
import { trackedOf } from './repo'
import type { GitDiffHunk, GitDiffLine, GitDiffResult, GitInlineChanges } from '../../../shared/git'

/**
 * 统一 diff 解析。
 *
 * `git diff` 的输出按文件分块，每块以 `diff --git` 开头，随后可能有
 * `new file` / `deleted file` / `rename from` / `Binary files ... differ` 等元信息，
 * 再往下是若干 `@@ -a,b +c,d @@` hunk。这里只解析单文件视角：一个文件一条
 * 路径，和编辑器面板一一对应，多文件 diff 不在本模块范围内。
 */

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const MAX_DIFF_CHARS = 8 * 1024 * 1024

/** 解析 unified diff 补丁文本；返回 hunk 列表与增删行数。 */
export function parseUnifiedDiff(text: string): {
  hunks: GitDiffHunk[]
  binary: boolean
  added: number
  deleted: number
  truncated: boolean
} {
  const truncated = text.length >= MAX_DIFF_CHARS
  const lines = text.split('\n')
  const hunks: GitDiffHunk[] = []
  let binary = false
  let added = 0
  let deleted = 0
  let current: GitDiffHunk | null = null
  let oldNo = 0
  let newNo = 0

  for (const raw of lines) {
    if (raw.startsWith('Binary files ') || raw === 'GIT binary patch') {
      binary = true
      current = null
      continue
    }

    const head = raw.match(HUNK_HEADER)
    if (head) {
      oldNo = Number(head[1])
      newNo = Number(head[3])
      current = {
        header: raw,
        oldStart: oldNo,
        oldLines: head[2] === undefined ? 1 : Number(head[2]),
        newStart: newNo,
        newLines: head[4] === undefined ? 1 : Number(head[4]),
        lines: []
      }
      hunks.push(current)
      continue
    }

    if (!current) continue

    // hunk 内部只认空上下文行、+、-、\ 四种；出现别的说明本块结束。
    const first = raw[0] ?? ' '
    if (raw === '' || first === ' ') {
      const body = raw === '' ? '' : raw.slice(1)
      current.lines.push({ type: 'context', text: body, oldNo, newNo })
      oldNo += 1
      newNo += 1
      continue
    }
    if (first === '+') {
      const body = raw.slice(1)
      current.lines.push({ type: 'add', text: body, oldNo: null, newNo })
      newNo += 1
      added += 1
      continue
    }
    if (first === '-') {
      const body = raw.slice(1)
      current.lines.push({ type: 'del', text: body, oldNo, newNo: null })
      oldNo += 1
      deleted += 1
      continue
    }
    if (first === '\\') {
      // `\ No newline at end of file`：纯提示，不占行号。
      current = null
      continue
    }

    // 元信息（index / --- / +++ 等）出现，说明 hunk 已结束。
    if (raw.startsWith('diff --git') || raw.startsWith('index ')) current = null
  }

  return { hunks, binary, added, deleted, truncated }
}

export interface DiffOptions {
  /** 读 index 侧（暂存）差异；false 读工作区侧。 */
  staged?: boolean
  /** 上下文行数，默认 3。 */
  context?: number
  /** 与某个提交比较；不给则比 HEAD。 */
  against?: string
}

/** 取单文件 diff。未跟踪文件按「全新增」处理。 */
export async function diffFile(
  root: string,
  rel: string,
  opts: DiffOptions = {}
): Promise<GitDiffResult> {
  const empty = {
    rel,
    staged: !!opts.staged,
    binary: false,
    hunks: [] as GitDiffHunk[],
    added: 0,
    deleted: 0
  }
  if (!rel) return { ok: false, error: '缺少文件路径', ...empty }

  const context = opts.context ?? 3

  // 未跟踪文件没有 diff 基线：`git diff -- rel` 只是安静地返回空，
  // 所以先查 tracked，再决定用 --no-index 对着空文件生成「全新增」。
  if (!opts.staged && !opts.against) {
    const tracked = await trackedOf(root, [rel])
    if (!tracked.has(rel)) {
      try {
        const { stdout } = await runGit(
          root,
          [
            '-c',
            'core.quotepath=false',
            'diff',
            '--no-color',
            '--no-ext-diff',
            '--no-index',
            '--',
            '/dev/null',
            rel
          ],
          { readonly: true, allowExitCodes: [1] }
        )
        const parsed = parseUnifiedDiff(stdout)
        return {
          ok: true,
          rel,
          staged: false,
          binary: parsed.binary,
          hunks: parsed.hunks,
          added: parsed.added,
          deleted: parsed.deleted,
          truncated: parsed.truncated || undefined
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          ...empty
        }
      }
    }
  }

  const args = ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff']
  if (opts.staged) args.push('--cached')
  if (opts.against) args.push(opts.against)
  args.push(`-U${context}`, '--', rel)

  try {
    const { stdout } = await runGit(root, args, {
      readonly: true,
      allowExitCodes: [1]
    })
    const parsed = parseUnifiedDiff(stdout)
    return {
      ok: true,
      rel,
      staged: !!opts.staged,
      binary: parsed.binary,
      hunks: parsed.hunks,
      added: parsed.added,
      deleted: parsed.deleted,
      truncated: parsed.truncated || undefined
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      ...empty
    }
  }
}

/**
 * 工作区相对 HEAD 的行级变更。
 *
 * 用工作区侧 diff（含未暂存改动）的 hunk 反推新文件行号：
 * 新增行进 added，替换块（同一 hunk 里既有 - 又有 +）的首个新行标记为 modified。
 * 这样 gutter 只需两串行号，不必在前端理解补丁。
 */
export async function inlineChanges(root: string, rel: string): Promise<GitInlineChanges> {
  const diff = await diffFile(root, rel, { staged: false })
  if (!diff.ok) return { ok: false, error: diff.error, added: [], modified: [] }

  const added: number[] = []
  const modified: number[] = []
  for (const hunk of diff.hunks) {
    let plusRun: number[] = []
    let delCount = 0
    const flush = (): void => {
      if (!plusRun.length) return
      if (delCount > 0) modified.push(plusRun[0])
      else added.push(...plusRun)
      plusRun = []
      delCount = 0
    }
    for (const line of hunk.lines) {
      if (line.type === 'del') {
        delCount += 1
        continue
      }
      if (line.type === 'add' && line.newNo !== null) {
        plusRun.push(line.newNo)
        continue
      }
      flush()
    }
    flush()
  }
  return { ok: true, added, modified }
}

/** 供 hunk 级暂存使用：把某个 hunk 变回可直接 `git apply --cached` 的补丁片段。 */
export function buildHunkPatch(rel: string, hunk: GitDiffHunk): string {
  const body = hunk.lines
    .map((line: GitDiffLine) => {
      if (line.type === 'add') return `+${line.text}`
      if (line.type === 'del') return `-${line.text}`
      return ` ${line.text}`
    })
    .join('\n')
  return [
    `diff --git a/${rel} b/${rel}`,
    `--- a/${rel}`,
    `+++ b/${rel}`,
    hunk.header,
    body,
    ''
  ].join('\n')
}
