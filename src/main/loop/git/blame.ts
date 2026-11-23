import { GitError, runGit } from './runner'
import type { BlameLine, BlameResult } from '../../../shared/git'

/**
 * 解析 `git blame --porcelain` 输出。
 *
 * 每个提交块：
 *   <sha> <orig-line> <final-line> <count>
 *   author <name>
 *   author-mail <<email>>
 *   author-time <unix>
 *   ...committer / summary...
 *   <空行>
 *   <该行内容>
 * 只取作者与标题；块头第三个数是当前文件行号（从 1 开始）。
 */

// 块头有两种形态：`sha orig final count` 与同提交后续行的 `sha orig final`，
// 边界提交还带 `^` 前缀。作者元数据只在该提交第一次出现时输出一次，
// 所以必须按 oid 缓存，不能假定每个块头后面都跟着 author 字段。
const HEADER = /^\^?([0-9a-f]{40})\s+\d+\s+(\d+)(?:\s+\d+)?$/
const ZERO = '0'.repeat(40)

interface CommitMeta {
  oid: string | null
  author: string
  authorMail: string
  authorTime: number
  summary: string
}

export function parseBlamePorcelain(text: string): BlameLine[] {
  const lines = text.split('\n')
  const result: BlameLine[] = []
  const cache = new Map<string, CommitMeta>()
  let i = 0

  while (i < lines.length) {
    const head = lines[i].match(HEADER)
    if (!head) {
      i += 1
      continue
    }
    const rawOid = head[1]
    const line = Number(head[2])
    i += 1

    let meta = cache.get(rawOid)
    // 本提交第一次出现时会紧跟一段元数据，以 `author ` 开头。
    if (lines[i]?.startsWith('author ')) {
      const fresh: CommitMeta = {
        oid: rawOid === ZERO ? null : rawOid,
        author: '',
        authorMail: '',
        authorTime: 0,
        summary: ''
      }
      while (i < lines.length && !lines[i].startsWith('\t')) {
        const raw = lines[i]
        if (raw.startsWith('author-mail ')) {
          fresh.authorMail = raw.slice('author-mail '.length).replace(/^<|>$/g, '')
        } else if (raw.startsWith('author-time ')) {
          fresh.authorTime = Number(raw.slice('author-time '.length)) * 1000
        } else if (raw.startsWith('author ')) {
          fresh.author = raw.slice('author '.length)
        } else if (raw.startsWith('summary ')) {
          fresh.summary = raw.slice('summary '.length)
        }
        i += 1
      }
      meta = fresh
      cache.set(rawOid, fresh)
    }
    if (!meta) {
      meta = {
        oid: rawOid === ZERO ? null : rawOid,
        author: '',
        authorMail: '',
        authorTime: 0,
        summary: ''
      }
    }

    // 跳过 Tab 开头的内容行。
    if (lines[i]?.startsWith('\t')) i += 1

    result.push({ line, ...meta })
  }

  result.sort((a, b) => a.line - b.line)
  return result
}

export interface BlameOptions {
  ignoreWhitespace?: boolean
}

/** 取单文件逐行 blame；未跟踪/无提交历史时 tracked=false，不抛错。 */
export async function blameFile(
  root: string,
  rel: string,
  opts: BlameOptions = {}
): Promise<BlameResult> {
  if (!rel) return { ok: false, error: '缺少文件路径', tracked: false, lines: [] }

  const args = ['blame', '--porcelain']
  if (opts.ignoreWhitespace) args.push('-w')
  args.push('--', rel)

  try {
    const { stdout } = await runGit(root, args, { readonly: true })
    return { ok: true, tracked: true, lines: parseBlamePorcelain(stdout) }
  } catch (err) {
    if (err instanceof GitError) {
      const stderr = err.stderr.toLowerCase()
      // 未跟踪、文件无历史、二进制等：当作无 blame 信息，不算命令故障。
      if (
        stderr.includes('no such path') ||
        stderr.includes('not a commit') ||
        stderr.includes('file is not tracked') ||
        stderr.includes('bad revision')
      ) {
        return { ok: true, tracked: false, lines: [] }
      }
      return { ok: false, error: err.stderr.trim(), tracked: false, lines: [] }
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      tracked: false,
      lines: []
    }
  }
}
