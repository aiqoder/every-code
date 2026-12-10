import * as fs from 'fs'
import * as path from 'path'
import { createPaths } from './paths'

/**
 * 搜索全部在本进程内实现：不调用 rg / fd 等系统命令。
 * Electron 从桌面启动时只继承 launchd 最小 PATH，跨平台也不保证有这些二进制，
 * 依赖外部命令会让同一份代码在别人的机器上行为不一致。
 */

const skipDirs = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'release',
  'vendor',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'coverage'
])

const READ_CONCURRENCY = 8
const MAX_FILE_BYTES = 4 * 1024 * 1024
const BINARY_PROBE_BYTES = 8 * 1024
const MAX_HITS_PER_FILE = 50

interface GrepArgs {
  pattern: string
  glob: string
  ignoreCase: boolean
  literal: boolean
  context: number
}

interface LineHit {
  /** 0 基行号 */
  line: number
  text: string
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
    glob: raw.glob ? String(raw.glob) : '',
    ignoreCase: raw.ignoreCase === true,
    literal: raw.literal === true,
    context: Math.max(0, Math.min(20, num(raw.context)))
  }
  const re = args.literal ? null : buildRegExp(args)
  const needle = Buffer.from(args.pattern, 'utf8')
  const foldedNeedle = args.ignoreCase ? foldAscii(needle) : needle
  const globRe = args.glob ? globToRegExp(args.glob) : null
  const blocks: string[] = []
  let matches = 0
  let hitLimit = false

  await forEachFile(searchAbs, async (file) => {
    if (matches >= limit) return false
    const rel = paths.workspaceRelative(file)
    if (globRe && !globRe.test(rel) && !globRe.test(path.basename(file))) return true
    const buf = await readBuffer(file)
    if (buf === null) return true
    const budget = Math.min(limit - matches, MAX_HITS_PER_FILE)
    const hits = re
      ? scanRegex(buf, re, budget)
      : scanLiteral(buf, needle, foldedNeedle, args.ignoreCase, budget)
    if (hits.length === 0) return true
    matches += hits.length
    blocks.push(formatBlock(rel, buf, hits, args.context))
    if (matches >= limit) {
      hitLimit = true
      return false
    }
    return true
  })

  if (blocks.length === 0) return '没有匹配'
  const suffix = hitLimit ? `\n… 已达到上限 ${limit}` : ''
  return blocks.join(args.context > 0 ? '\n--\n' : '\n') + suffix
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
  const match = buildFindMatcher(pattern)
  const found: string[] = []
  await forEachFile(searchAbs, async (file) => {
    if (found.length >= limit) return false
    const rel = paths.workspaceRelative(file)
    if (match(rel)) found.push(rel)
    return true
  })
  if (found.length === 0) return '没有匹配'
  const suffix = found.length >= limit ? `\n… 已达到上限 ${limit}` : ''
  return found.join('\n') + suffix
}

/** 固定字符串按字节找，偏移换算行号/行文本，命中行再截断行内容。 */
function scanLiteral(
  buf: Buffer,
  needle: Buffer,
  foldedNeedle: Buffer,
  ignoreCase: boolean,
  budget: number
): LineHit[] {
  if (needle.length === 0 || budget <= 0) return []
  const haystack = ignoreCase ? foldAscii(buf) : buf
  const offsets: number[] = []
  let from = 0
  while (offsets.length < budget) {
    const found = haystack.indexOf(foldedNeedle, from)
    if (found < 0) break
    offsets.push(found)
    from = found + foldedNeedle.length
  }
  return describeHits(buf, offsets)
}

/** 正则模式按行匹配（逐行切分，避免整份大数组）。 */
function scanRegex(buf: Buffer, re: RegExp, budget: number): LineHit[] {
  const text = buf.toString('utf8')
  const hits: LineHit[] = []
  let line = 0
  let pos = 0
  while (pos <= text.length && hits.length < budget) {
    const nl = text.indexOf('\n', pos)
    const end = nl < 0 ? text.length : nl
    const content = text.slice(pos, end).replace(/\r$/, '')
    if (re.test(content)) hits.push({ line, text: content })
    if (nl < 0) break
    pos = nl + 1
    line++
  }
  return hits
}

/** 单趟扫描把字节偏移换算成行号与整行文本。 */
function describeHits(buf: Buffer, offsets: number[]): LineHit[] {
  if (offsets.length === 0) return []
  const hits: LineHit[] = []
  let cursor = 0
  let line = 0
  let lineStart = 0
  let next = 0
  while (next < offsets.length) {
    const target = offsets[next]
    const nl = buf.indexOf(10, cursor)
    const lineEnd = nl < 0 ? buf.length : nl
    if (target <= lineEnd) {
      let end = lineEnd
      if (end > lineStart && buf[end - 1] === 13) end--
      // 同一行多处命中只报一次
      if (hits.length === 0 || hits[hits.length - 1].line !== line) {
        hits.push({ line, text: buf.toString('utf8', lineStart, end) })
      }
      next++
      continue
    }
    if (nl < 0) break
    cursor = nl + 1
    lineStart = cursor
    line++
  }
  return hits
}

/** 命中行输出 `rel:line:text`，上下文行输出 `rel-line-text`，命中块之间用 `--` 分隔。 */
function formatBlock(rel: string, buf: Buffer, hits: LineHit[], context: number): string {
  const clip = (value: string): string => (value.length > 240 ? `${value.slice(0, 240)}…` : value)
  if (context === 0) {
    return hits.map((hit) => `${rel}:${hit.line + 1}:${clip(hit.text)}`).join('\n')
  }
  const lines = buf
    .toString('utf8')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
  const matched = new Set(hits.map((hit) => hit.line))
  const out: string[] = []
  let cursor = -1
  for (const hit of hits) {
    const from = Math.max(0, hit.line - context)
    const to = Math.min(lines.length - 1, hit.line + context)
    for (let i = Math.max(from, cursor + 1); i <= to; i++) {
      const sep = matched.has(i) ? ':' : '-'
      out.push(`${rel}${sep}${i + 1}${sep}${clip(lines[i])}`)
    }
    cursor = Math.max(cursor, to)
  }
  return out.join('\n')
}

function buildRegExp(args: GrepArgs): RegExp {
  const flags = args.ignoreCase ? 'i' : ''
  try {
    return new RegExp(args.pattern, flags)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`无效的正则: ${detail}`, { cause: err })
  }
}

/** 读取文件字节；二进制或超大文件返回 null。异步读取，并发才真正生效。 */
async function readBuffer(file: string): Promise<Buffer | null> {
  let handle: fs.promises.FileHandle | undefined
  try {
    const info = await fs.promises.stat(file)
    if (!info.isFile() || info.size === 0 || info.size > MAX_FILE_BYTES) return null
    handle = await fs.promises.open(file, 'r')
    const probe = Buffer.alloc(Math.min(BINARY_PROBE_BYTES, info.size))
    await handle.read(probe, 0, probe.length, 0)
    if (probe.includes(0)) return null
    return await handle.readFile()
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** 只折叠 ASCII 大小写，长度不变，字节偏移可直接复用。 */
function foldAscii(buf: Buffer): Buffer {
  const out = Buffer.allocUnsafe(buf.length)
  for (let i = 0; i < buf.length; i++) {
    const code = buf[i]
    out[i] = code >= 65 && code <= 90 ? code + 32 : code
  }
  return out
}

/** 先收集文件列表（并发 readdir），再固定并发处理，避免边遍历边扫描时并发掉到 1。 */
async function forEachFile(
  root: string,
  onFile: (file: string) => Promise<boolean>
): Promise<void> {
  try {
    if (fs.statSync(root).isFile()) {
      await onFile(root)
      return
    }
  } catch {
    return
  }
  const files = await listFiles(root)
  let cursor = 0
  let stopped = false

  async function worker(): Promise<void> {
    while (!stopped) {
      const index = cursor++
      if (index >= files.length) return
      if (!(await onFile(files[index]))) stopped = true
    }
  }

  await Promise.all(Array.from({ length: READ_CONCURRENCY }, () => worker()))
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = []
  let dirs: string[] = [root]
  while (dirs.length > 0) {
    const next: string[] = []
    for (let i = 0; i < dirs.length; i += READ_CONCURRENCY) {
      const batch = dirs.slice(i, i + READ_CONCURRENCY)
      const results = await Promise.all(
        batch.map((dir) =>
          fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[])
        )
      )
      results.forEach((entries, k) => {
        for (const entry of entries) {
          const full = path.join(batch[k], entry.name)
          if (entry.isDirectory()) {
            if (!skipDirs.has(entry.name)) next.push(full)
            continue
          }
          if (entry.isFile()) files.push(full)
        }
      })
    }
    dirs = next
  }
  return files
}

/**
 * find 的匹配规则：带通配符按 glob 全匹配，不带就按「路径里包含」。
 *
 * 模型经常只给一个名字片段（config、shareDialog）。老的 fd 把 pattern 当正则
 * 在文件名上做子串匹配，这类写法过去能命中；只做 glob 全匹配就一条都搜不到。
 * 片段全小写时忽略大小写（与 fd 的 smart case 一致）。
 */
function buildFindMatcher(pattern: string): (rel: string) => boolean {
  const raw = pattern.replace(/^\.\//, '')
  if (!/[*?[\]{}]/.test(raw)) {
    if (raw === raw.toLowerCase()) {
      const needle = raw.toLowerCase()
      return (rel) => rel.toLowerCase().includes(needle)
    }
    return (rel) => rel.includes(raw)
  }
  const re = globToRegExp(normalizeFindPattern(raw))
  // 模型偶尔直接写正则（.*share.*、share.*\.vue），这时再按正则试一遍，避免白跑一趟
  const asRegex = looksLikeRegex(raw) ? compileRegex(raw) : null
  return (rel) => {
    const name = path.basename(rel)
    if (re.test(rel) || re.test(name)) return true
    return asRegex ? asRegex.test(rel) || asRegex.test(name) : false
  }
}

/** 出现这些记号就不像 glob 了，按正则再兜一次。 */
function looksLikeRegex(pattern: string): boolean {
  return /(\.\*|\.\+|\\|\(|\)|\||\^|\$)/.test(pattern)
}

function compileRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, pattern === pattern.toLowerCase() ? 'i' : '')
  } catch {
    return null
  }
}

function normalizeFindPattern(pattern: string): string {
  if (pattern.startsWith('**/')) return pattern
  if (!pattern.includes('/')) return `**/${pattern}`
  return pattern
}

/**
 * glob → RegExp。除 `*` / `**` / `?` 外支持 `[abc]`、`[!abc]`、`{a,b}`，
 * 因为模型经常写 `*[sS]hare[dD]ialog*` 这种按字符类表示大小写的写法。
 */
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
    if (ch === '[') {
      const close = normalized.indexOf(']', i + 1)
      if (close > i + 1) {
        let body = normalized.slice(i + 1, close)
        if (body.startsWith('!')) body = `^${body.slice(1)}`
        source += `[${body.replace(/\\/g, '\\\\')}]`
        i = close
        continue
      }
    }
    if (ch === '{') {
      const close = normalized.indexOf('}', i + 1)
      if (close > i + 1) {
        const body = normalized.slice(i + 1, close)
        source += `(?:${body.split(',').map(escapeRegExp).join('|')})`
        i = close
        continue
      }
    }
    if ('\\^$+?.()|{}[]'.includes(ch)) source += '\\'
    source += ch
  }
  return new RegExp(`^${source}$`)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
