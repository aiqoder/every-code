import * as fs from 'fs'
import { createPaths } from './paths'
import { defaultMaxBytes, defaultMaxLines, formatSize, truncateHead, utf8ByteLen } from './truncate'

export function runRead(raw: Record<string, unknown>, workspace: string): string {
  const input = String(raw.path ?? '').trim()
  if (!input) throw new Error('path 不能为空')
  const { resolveWorkspacePath } = createPaths(workspace)
  const abs = resolveWorkspacePath(input)
  const info = fs.statSync(abs)
  if (info.isDirectory()) throw new Error(`不是文件: ${input}`)
  const text = fs.readFileSync(abs, 'utf8')
  const allLines = text.split('\n')
  const totalFileLines = allLines.length
  const offset = num(raw.offset)
  let startLine = 0
  if (offset > 0) startLine = offset - 1
  const startLineDisplay = startLine + 1
  if (startLine >= allLines.length) {
    throw new Error(
      `offset ${startLineDisplay} is beyond end of file (${totalFileLines} lines total)`
    )
  }
  const limit = num(raw.limit)
  let selected: string
  let userLimitedLines = 0
  if (limit >= 0) {
    const endLine = Math.min(allLines.length, startLine + limit)
    selected = allLines.slice(startLine, endLine).join('\n')
    userLimitedLines = endLine - startLine
  } else {
    selected = allLines.slice(startLine).join('\n')
  }
  const truncation = truncateHead(selected, defaultMaxLines, defaultMaxBytes)
  if (truncation.firstLineExceedsLimit) {
    const firstLineSize = formatSize(utf8ByteLen(allLines[startLine]))
    return `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(defaultMaxBytes)} limit. Use shell_exec with sed/head to read a portion of this line]`
  }
  if (truncation.truncated) {
    const endLineDisplay = startLineDisplay + truncation.outputLines - 1
    const nextOffset = endLineDisplay + 1
    if (truncation.truncatedBy === 'lines') {
      return `${truncation.content}\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`
    }
    return `${truncation.content}\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(defaultMaxBytes)} limit). Use offset=${nextOffset} to continue.]`
  }
  if (userLimitedLines > 0 && startLine + userLimitedLines < allLines.length) {
    const remaining = allLines.length - (startLine + userLimitedLines)
    const nextOffset = startLine + userLimitedLines + 1
    return `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`
  }
  return truncation.content
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : -1
}
