import type {
  GitCommitContext,
  GitCommitFileSummary,
  GitDiffResult,
  GitFileStatus
} from '../../../shared/git'
import { diffFile } from './diff'
import { gitLog } from './log'
import { getRepoInfo } from './repo'
import { getStatus } from './status'

/**
 * 提交说明的上下文收集。
 *
 * 只读 git，不改 index：暂存区非空时取暂存区（用户点了生成就是要提交这部分），
 * 否则退回工作区，未跟踪文件由 diffFile 用 --no-index 补齐「全新增」。
 * 补丁按字符截断，避免一次把几十 MB 差异甩给模型。
 */

const MAX_PATCH_CHARS = 60_000
const MAX_FILES = 80

function fail(error: string): GitCommitContext {
  return { ok: false, error, staged: false, files: [], patch: '', recent: [] }
}

function fileSummary(file: GitFileStatus): GitCommitFileSummary {
  return {
    rel: file.rel,
    status: file.kind,
    additions: file.added,
    deletions: file.deleted,
    binary: false
  }
}

/** 把解析后的 hunk 还原成统一 diff 文本；无 hunk（二进制/纯改名）返回空串。 */
function renderPatch(rel: string, diff: GitDiffResult): string {
  if (!diff.hunks.length) return ''
  const lines = [`diff --git a/${rel} b/${rel}`]
  for (const hunk of diff.hunks) {
    lines.push(hunk.header)
    for (const line of hunk.lines) {
      if (line.type === 'add') lines.push(`+${line.text}`)
      else if (line.type === 'del') lines.push(`-${line.text}`)
      else lines.push(` ${line.text}`)
    }
  }
  return `${lines.join('\n')}\n`
}

export async function commitContext(root: string): Promise<GitCommitContext> {
  if (!root) return fail('缺少仓库路径')

  const status = await getStatus(root)
  if (!status.ok) return fail(status.error || '读取改动失败')

  // 暂存区优先：生成说明的目的就是给即将提交的内容命名。
  const useStaged = status.staged.length > 0
  const list = useStaged ? status.staged : [...status.unstaged, ...status.conflicted]
  if (!list.length) return fail('没有可提交的改动')

  const files: GitCommitFileSummary[] = []
  let patch = ''
  let truncated = list.length > MAX_FILES

  for (const file of list.slice(0, MAX_FILES)) {
    const summary = fileSummary(file)
    files.push(summary)
    if (patch.length >= MAX_PATCH_CHARS) continue

    const diff = await diffFile(root, file.rel, { staged: useStaged })
    if (!diff.ok) continue
    summary.binary = diff.binary
    if (diff.truncated) truncated = true

    const text = renderPatch(file.rel, diff)
    if (!text) continue
    if (patch.length + text.length > MAX_PATCH_CHARS) {
      patch += text.slice(0, MAX_PATCH_CHARS - patch.length)
      truncated = true
      continue
    }
    patch += text
  }

  const repo = await getRepoInfo(root)
  const log = await gitLog(root, { limit: 10 })

  return {
    ok: true,
    staged: useStaged,
    branch: repo.branch || undefined,
    files,
    patch,
    recent: log.ok ? log.commits.map((item) => item.summary) : [],
    truncated: truncated || undefined
  }
}
