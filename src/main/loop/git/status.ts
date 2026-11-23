import { getRepoInfo } from './repo'
import { runGit } from './runner'
import type { GitFileStatus, GitStatusCode, GitStatusResult } from '../../../shared/git'

/**
 * 解析 `git status --porcelain=v2 -z` 输出。
 *
 * v2 记录类型：
 *   1  普通修改    1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <PATH>
 *   2  重命名/复制 2 <XY> <sub> ... <score> <PATH> \0 <ORIG_PATH>
 *   u  未合并      u <XY> <sub> <m1> <m2> <m3> <h1> <h2> <h3> <PATH>
 *   ?  未跟踪      ? <PATH>
 * -z 模式下字段与路径均以 NUL 分隔，路径不做引号转义。
 */

function statusCode(x: string, y: string): GitStatusCode {
  if (x === '?' || y === '?') return '?'
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'U'
  const code = x !== '.' ? x : y
  switch (code) {
    case 'M':
    case 'A':
    case 'D':
    case 'R':
      return code
    default:
      return 'M'
  }
}

function parseRecord(fields: string[]): GitFileStatus | null {
  const type = fields[0]
  if (type === '?') {
    const rel = fields[1]
    if (!rel) return null
    return { rel, kind: '?', staged: false, unstaged: true, added: 0, deleted: 0 }
  }

  if (type === 'u') {
    const rel = fields[fields.length - 1]
    if (!rel) return null
    return {
      rel,
      kind: 'U',
      staged: false,
      unstaged: true,
      added: 0,
      deleted: 0,
      conflict: true
    }
  }

  if (type === '1' || type === '2') {
    const xy = fields[1] ?? '..'
    const x = xy[0] ?? '.'
    const y = xy[1] ?? '.'
    const conflict = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
    const rel = type === '2' ? fields[fields.length - 2] : fields[fields.length - 1]
    const origRel = type === '2' ? fields[fields.length - 1] : undefined
    if (!rel) return null
    return {
      rel,
      kind: statusCode(x, y),
      staged: x !== '.',
      unstaged: y !== '.',
      added: 0,
      deleted: 0,
      conflict,
      newRel: type === '2' ? origRel : undefined
    }
  }

  return null
}

export function parseStatusPorcelain(zOutput: string): GitFileStatus[] {
  const records: GitFileStatus[] = []
  const tokens = zOutput.split('\0')
  let i = 0
  while (i < tokens.length) {
    const line = tokens[i]
    if (!line) {
      i += 1
      continue
    }
    const fields = line.split(' ')
    const type = fields[0]
    // 重命名记录：第二个 NUL 段是原路径，消费掉。
    if (type === '2') {
      const orig = tokens[i + 1]
      fields.push(orig || '')
      i += 2
    } else {
      i += 1
    }
    const record = parseRecord(fields)
    if (record) records.push(record)
  }
  return records
}

/** 工作区状态：分组为已暂存 / 未暂存 / 冲突。 */
export async function getStatus(root: string): Promise<GitStatusResult> {
  const info = await getRepoInfo(root)
  if (!info.isRepo) {
    return {
      ok: info.ok,
      error: info.error,
      staged: [],
      unstaged: [],
      conflicted: [],
      ahead: 0,
      behind: 0
    }
  }

  // `all` 而不是 `normal`：未跟踪目录要展开成具体文件，
  // 否则变更树里只剩一个目录节点，看不到里面有什么、也无法逐文件暂存。
  const { stdout } = await runGit(
    root,
    ['status', '--porcelain=v2', '-z', '--untracked-files=all'],
    { readonly: true }
  )
  const all = parseStatusPorcelain(stdout)

  const staged = all.filter((f) => f.staged && !f.conflict)
  const unstaged = all.filter((f) => f.unstaged && !f.conflict)
  const conflicted = all.filter((f) => f.conflict)

  return {
    ok: true,
    staged,
    unstaged,
    conflicted,
    ahead: info.ahead,
    behind: info.behind
  }
}
