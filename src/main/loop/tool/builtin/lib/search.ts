import { execFile } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { promisify } from 'util'
import { createPaths, type WorkspacePaths } from './paths'

interface ExecResult {
  stdout: string
}

const execFileAsync = promisify(execFile) as unknown as (
  bin: string,
  args: string[],
  options: { maxBuffer: number; timeout: number }
) => Promise<ExecResult>

const skipDirs = new Set(['node_modules', '.git', 'dist', 'out', 'release', 'vendor'])

interface GrepArgs {
  pattern: string
  path?: unknown
  glob: string
  ignoreCase: boolean
  literal: boolean
  context: number
}

export async function runGrep(raw: Record<string, unknown>, workspace: string): Promise<string> {
  const pattern = String(raw.pattern ?? '').trim()
  if (!pattern) throw new Error('pattern 不能为空')
  const paths = createPaths(workspace)
  const searchAbs = paths.resolveWorkspacePath(raw.path ?? '')
  fs.statSync(searchAbs)
  const limit = num(raw.limit) > 0 ? num(raw.limit) : 100
  const args: GrepArgs = {
    pattern,
    path: raw.path,
    glob: raw.glob ? String(raw.glob) : '',
    ignoreCase: raw.ignoreCase === true,
    literal: raw.literal === true,
    context: num(raw.context)
  }
  try {
    return await grepWithRg(searchAbs, args, pattern, limit, paths)
  } catch (err) {
    if (!isMissing(err)) throw err
    return grepFallback(searchAbs, args, pattern, limit, paths)
  }
}

export async function runFind(raw: Record<string, unknown>, workspace: string): Promise<string> {
  const pattern = String(raw.pattern ?? '').trim()
  if (!pattern) throw new Error('pattern 不能为空')
  const paths = createPaths(workspace)
  const searchAbs = paths.resolveWorkspacePath(raw.path ?? '')
  try {
    fs.statSync(searchAbs)
  } catch {
    throw new Error(`路径不存在: ${String(raw.path ?? '').trim()}`)
  }
  const limit = num(raw.limit) > 0 ? num(raw.limit) : 1000
  try {
    return await findWithFd(searchAbs, pattern, limit, paths)
  } catch (err) {
    if (!isMissing(err)) throw err
    return findFallback(searchAbs, pattern, limit, paths)
  }
}

async function grepWithRg(
  searchAbs: string,
  args: GrepArgs,
  pattern: string,
  limit: number,
  paths: WorkspacePaths
): Promise<string> {
  const cmd = ['--json', '--color', 'never', '--max-count', String(limit)]
  if (args.ignoreCase) cmd.push('-i')
  if (args.literal) cmd.push('-F')
  if (args.glob) cmd.push('--glob', args.glob)
  if (args.context > 0) cmd.push('-C', String(args.context))
  cmd.push('--', pattern, searchAbs)
  const stdout = await runMaybeMissing('rg', cmd)
  const lines: string[] = []
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue
    let event: RgEvent
    try {
      event = JSON.parse(line) as RgEvent
    } catch {
      continue
    }
    if (event.type !== 'match') continue
    const file = event.data?.path?.text || ''
    const rel = file ? paths.workspaceRelative(file) : file
    const text = (event.data?.lines?.text || '').replace(/\n$/, '')
    lines.push(`${rel}:${event.data?.line_number ?? 0}:${text}`)
    if (lines.length >= limit) break
  }
  if (lines.length === 0) return '没有匹配'
  return lines.join('\n')
}

interface RgEvent {
  type?: string
  data?: {
    path?: { text?: string }
    lines?: { text?: string }
    line_number?: number
  }
}

function grepFallback(
  searchAbs: string,
  args: GrepArgs,
  pattern: string,
  limit: number,
  paths: WorkspacePaths
): string {
  const flags = args.ignoreCase ? 'i' : ''
  const source = args.literal ? escapeRegExp(pattern) : pattern
  let re: RegExp
  try {
    re = new RegExp(source, flags)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`无效的正则: ${detail}`, { cause: err })
  }
  const matches: string[] = []
  const globRe = args.glob ? globToRegExp(args.glob) : null
  walk(searchAbs, (file) => {
    if (matches.length >= limit) return
    const rel = paths.workspaceRelative(file)
    if (globRe && !globRe.test(rel) && !globRe.test(file.split('/').pop() || '')) return
    let text: string
    try {
      const buf = fs.readFileSync(file)
      if (buf.includes(0)) return
      if (buf.length > 1024 * 1024) return
      text = buf.toString('utf8')
    } catch {
      return
    }
    text.split('\n').forEach((line, index) => {
      if (matches.length >= limit) return
      if (!re.test(line)) return
      matches.push(`${rel}:${index + 1}:${line}`)
    })
  })
  if (matches.length === 0) return '没有匹配'
  const suffix = matches.length >= limit ? `\n… 已达到上限 ${limit}` : ''
  return matches.join('\n') + suffix
}

async function findWithFd(
  searchAbs: string,
  pattern: string,
  limit: number,
  paths: WorkspacePaths
): Promise<string> {
  const cmd = [
    '--glob',
    '--color',
    'never',
    '--hidden',
    '--no-require-git',
    '--max-results',
    String(limit),
    '--',
    pattern,
    searchAbs
  ]
  const stdout = await runMaybeMissing('fd', cmd)
  const found = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, limit)
    .map((line) => paths.workspaceRelative(line))
  if (found.length === 0) return '没有匹配'
  return found.join('\n')
}

function findFallback(
  searchAbs: string,
  pattern: string,
  limit: number,
  paths: WorkspacePaths
): string {
  const re = globToRegExp(normalizeFindPattern(pattern))
  const found: string[] = []
  walk(searchAbs, (file) => {
    if (found.length >= limit) return
    const rel = paths.workspaceRelative(file)
    const base = rel.split('/').pop() || rel
    if (re.test(rel) || re.test(base)) found.push(rel)
  })
  if (found.length === 0) return '没有匹配'
  return found.join('\n')
}

function normalizeFindPattern(pattern: string): string {
  if (pattern.startsWith('**/')) return pattern
  if (!pattern.includes('/')) return `**/${pattern}`
  return pattern
}

function walk(dir: string, onFile: (file: string) => void): void {
  let info: fs.Stats
  try {
    info = fs.statSync(dir)
  } catch {
    return
  }
  if (info.isFile()) {
    onFile(dir)
    return
  }
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue
      walk(path.join(dir, entry.name), onFile)
      continue
    }
    if (entry.isFile()) onFile(path.join(dir, entry.name))
  }
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/')
  let source = ''
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    if (ch === '*' && normalized[i + 1] === '*') {
      source += '.*'
      i++
      if (normalized[i + 1] === '/') i++
      continue
    }
    if (ch === '*') {
      source += '[^/]*'
      continue
    }
    if (ch === '?') {
      source += '[^/]'
      continue
    }
    if ('\\^$+?.()|{}[]'.includes(ch)) source += '\\'
    source += ch
  }
  return new RegExp(`^${source}$`)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function runMaybeMissing(bin: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      maxBuffer: 8 * 1024 * 1024,
      timeout: 60_000
    })
    return stdout
  } catch (err) {
    const detail = err as { code?: string | number; stdout?: string }
    if (detail.code === 'ENOENT') throw err
    if (detail.code === 1) return detail.stdout || ''
    if (typeof detail.stdout === 'string' && detail.stdout) return detail.stdout
    throw err
  }
}

function isMissing(err: unknown): boolean {
  return !!err && (err as { code?: string }).code === 'ENOENT'
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
