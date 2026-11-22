import { execFile } from 'child_process'
import { promises as fs, type Dirent } from 'fs'
import { join, resolve } from 'path'
import { promisify } from 'util'
import type {
  EditorContentHit,
  EditorContentSearch,
  EditorDefinitionResult,
  EditorFileHit,
  EditorFileSearch,
  EditorSearchOptions,
  EditorSymbolDef
} from '../../shared/editor'
import { rankFileHits } from '../../shared/editorSearch'
import { hasIgnoredSegment, IGNORED_DIRS } from './editorFs'

/**
 * 编辑器的文件清单索引、文件名搜索、内容搜索、符号索引。
 *
 * 全部由主进程持有：渲染进程只拿结果，不把几万条路径搬来搬去。
 * 三份数据各自带 TTL 缓存，首次访问凉启动，之后都是内存命中。
 */

const execFileAsync = promisify(execFile) as unknown as (
  bin: string,
  args: string[],
  options: { cwd: string; maxBuffer: number; timeout: number }
) => Promise<{ stdout: string; stderr: string }>

const INDEX_TTL = 30_000
const SYMBOL_TTL = 60_000
/** 单仓库索引上限：超过就截断，避免超大仓库把内存吃满。 */
const MAX_FILES = 50_000
const MAX_HITS = 200
const MAX_HITS_PER_FILE = 5
/** 文本/符号索引只读小文件，超过这个体积跳过。 */
const MAX_INDEX_FILE_BYTES = 512 * 1024
const MAX_SYMBOL_FILES = 8_000
const MAX_SYMBOLS = 120_000
const MAX_DECL_PER_FILE = 300

interface FileIndex {
  builtAt: number
  items: EditorFileHit[]
  truncated: boolean
}

const fileIndexCache = new Map<string, FileIndex>()
const fileIndexPending = new Map<string, Promise<FileIndex>>()

interface SymbolIndex {
  builtAt: number
  map: Map<string, EditorSymbolDef[]>
  truncated: boolean
  files: number
}

const symbolIndexCache = new Map<string, SymbolIndex>()
const symbolIndexPending = new Map<string, Promise<SymbolIndex>>()

function cacheKey(root: string): string {
  return resolve(root)
}

/** 给 rg 用的目录排除参数，避免把 node_modules 这类大目录真的走一遍。 */
function rgGlobs(): string[] {
  const globs: string[] = []
  for (const dir of IGNORED_DIRS) globs.push('-g', `!${dir}/**`)
  return globs
}

async function listWithRg(root: string): Promise<string[]> {
  const { stdout } = await execFileAsync('rg', ['--files', '--hidden', ...rgGlobs()], {
    cwd: root,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 8000
  })
  return stdout.split('\n').filter(Boolean)
}

/** rg 不可用时的兜底：按目录广度优先，每批 8 个目录并发。 */
async function listByWalk(root: string): Promise<string[]> {
  const out: string[] = []
  const queue: string[] = ['']
  while (queue.length > 0 && out.length < MAX_FILES) {
    const batch = queue.splice(0, 8)
    const listings = await Promise.all(
      batch.map((rel) =>
        fs
          .readdir(join(root, rel), { withFileTypes: true })
          .then((entries) => ({ rel, entries }))
          .catch(() => ({ rel, entries: [] as Dirent[] }))
      )
    )
    for (const { rel, entries } of listings) {
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue
          queue.push(rel ? `${rel}/${entry.name}` : entry.name)
          continue
        }
        if (!entry.isFile()) continue
        out.push(rel ? `${rel}/${entry.name}` : entry.name)
        if (out.length >= MAX_FILES) break
      }
    }
  }
  return out
}

async function buildFileIndex(root: string): Promise<FileIndex> {
  let rels: string[]
  try {
    rels = await listWithRg(root)
  } catch {
    rels = await listByWalk(root)
  }
  const items: EditorFileHit[] = []
  let truncated = false
  for (const raw of rels) {
    const rel = raw.replace(/\\/g, '/').replace(/^\.\//, '')
    if (!rel || hasIgnoredSegment(rel)) continue
    const name = rel.split('/').pop() || rel
    items.push({ rel, name, dir: false, size: 0 })
    if (items.length >= MAX_FILES) {
      truncated = true
      break
    }
  }
  return { builtAt: Date.now(), items, truncated }
}

async function getFileIndex(root: string): Promise<FileIndex> {
  const key = cacheKey(root)
  const hit = fileIndexCache.get(key)
  if (hit && Date.now() - hit.builtAt < INDEX_TTL) return hit
  const pending = fileIndexPending.get(key)
  if (pending) return pending
  const task = buildFileIndex(key)
    .then((index) => {
      fileIndexCache.set(key, index)
      return index
    })
    .finally(() => fileIndexPending.delete(key))
  fileIndexPending.set(key, task)
  return task
}

/** 文件名搜索：索引里排好序再返回，IPC 只传前几十条。 */
export async function searchFiles(
  root: string,
  query: string,
  limit = 60
): Promise<EditorFileSearch> {
  const key = cacheKey(root)
  const stat = await fs.stat(key).catch(() => null)
  if (!stat || !stat.isDirectory()) return { ok: false, error: '目录不存在', items: [] }
  try {
    const index = await getFileIndex(key)
    const max = Math.max(1, Math.min(Number(limit) || 60, 200))
    const items = query.trim() ? rankFileHits(index.items, query, max) : index.items.slice(0, max)
    return { ok: true, items, truncated: index.truncated, total: index.items.length }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      items: []
    }
  }
}

interface RgJsonLine {
  type: string
  data?: {
    path?: { text?: string }
    line_number?: number
    submatches?: { start?: number; end?: number }[]
    lines?: { text?: string }
  }
}

function clipLine(text: string): string {
  const line = text.replace(/[\r\n]+$/, '')
  return line.length > 240 ? `${line.slice(0, 240)}…` : line
}

/** 内容搜索：优先 rg --json，没有 rg 就按文件索引逐个读。 */
export async function searchContent(
  root: string,
  query: string,
  options: EditorSearchOptions = {}
): Promise<EditorContentSearch> {
  const key = cacheKey(root)
  if (!query.trim()) return { ok: true, items: [] }
  try {
    const items = await contentWithRg(key, query, options)
    return { ok: true, items, truncated: items.length >= MAX_HITS }
  } catch {
    try {
      const items = await contentByWalk(key, query, options)
      return { ok: true, items, truncated: items.length >= MAX_HITS }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        items: []
      }
    }
  }
}

async function contentWithRg(
  root: string,
  query: string,
  options: EditorSearchOptions
): Promise<EditorContentHit[]> {
  const args = ['--json', '--max-count', String(MAX_HITS_PER_FILE), '--max-columns', '300']
  if (options.ignoreCase) args.push('-i')
  if (!options.regex) args.push('-F')
  if (options.glob) args.push('-g', options.glob)
  args.push('--', query, '.')
  let stdout: string
  try {
    stdout = (
      await execFileAsync('rg', args, {
        cwd: root,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 8000
      })
    ).stdout
  } catch (err) {
    // rg 没有命中时退出码是 1，输出照常要解析；其它错误（ENOENT、超时）才走兜底。
    const failure = err as { code?: number; stdout?: string }
    if (failure.code !== 1 || !failure.stdout) throw err
    stdout = failure.stdout
  }
  const items: EditorContentHit[] = []
  for (const line of stdout.split('\n')) {
    if (items.length >= MAX_HITS) break
    if (!line.startsWith('{')) continue
    let event: RgJsonLine
    try {
      event = JSON.parse(line) as RgJsonLine
    } catch {
      continue
    }
    if (event.type !== 'match' || !event.data) continue
    const rel = (event.data.path?.text || '').replace(/\\/g, '/').replace(/^\.\//, '')
    const sub = event.data.submatches?.[0]
    if (!rel || !sub) continue
    items.push({
      rel,
      line: event.data.line_number || 1,
      col: sub.start || 0,
      length: Math.max(1, (sub.end || 0) - (sub.start || 0)),
      text: clipLine(event.data.lines?.text || '')
    })
  }
  return items
}

/** rg 缺失时的兜底：只扫文本类文件，按文件索引顺序，凑够 200 条就停。 */
async function contentByWalk(
  root: string,
  query: string,
  options: EditorSearchOptions
): Promise<EditorContentHit[]> {
  const index = await getFileIndex(root)
  const re = options.regex
    ? new RegExp(query, options.ignoreCase ? 'gi' : 'g')
    : new RegExp(escapeRegExp(query), options.ignoreCase ? 'gi' : 'g')
  const items: EditorContentHit[] = []
  const cache = new Set<string>()
  for (const hit of index.items) {
    if (items.length >= MAX_HITS) break
    if (cache.size >= 600) break
    cache.add(hit.rel)
    if (looksBinaryExt(hit.rel)) continue
    const abs = join(root, hit.rel)
    let text: string
    try {
      const stat = await fs.stat(abs)
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue
      text = await fs.readFile(abs, 'utf8')
    } catch {
      continue
    }
    if (text.includes('\u0000')) continue
    const lines = text.split('\n')
    let perFile = 0
    for (let i = 0; i < lines.length; i += 1) {
      if (perFile >= MAX_HITS_PER_FILE) break
      re.lastIndex = 0
      const match = re.exec(lines[i])
      if (!match) continue
      items.push({
        rel: hit.rel,
        line: i + 1,
        col: match.index,
        length: Math.max(1, match[0].length),
        text: clipLine(lines[i])
      })
      perFile += 1
      if (items.length >= MAX_HITS) break
    }
  }
  return items
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function looksBinaryExt(rel: string): boolean {
  return /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg|mp4|webm|mov|mkv|mp3|wav|m4a|aac|flac|ogg|pdf|zip|gz|tgz|7z|rar|exe|dll|so|dylib|bin|wasm|class|jar|woff2?|ttf|otf|psd)$/i.test(
    rel
  )
}

// ---- 符号索引 ----

const SYMBOL_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'vue',
  'go',
  'py',
  'rs',
  'java',
  'kt',
  'cs',
  'rb',
  'php',
  'swift',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'm',
  'mm'
])

interface DeclPattern {
  /** 语言族，决定用哪套正则 */
  family: 'js' | 'go' | 'py' | 'rs' | 'jvm' | 'generic'
  kind: string
  re: RegExp
}

/** 声明提取只求「够用」：同名多定义时渲染进程会弹候选，不假装精确。 */
const DECL_PATTERNS: DeclPattern[] = [
  {
    family: 'js',
    kind: 'function',
    re: /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm
  },
  {
    family: 'js',
    kind: 'class',
    re: /^[ \t]*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm
  },
  {
    family: 'js',
    kind: 'interface',
    re: /^[ \t]*(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/gm
  },
  {
    family: 'js',
    kind: 'type',
    re: /^[ \t]*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/gm
  },
  {
    family: 'js',
    kind: 'enum',
    re: /^[ \t]*(?:export\s+)?(?:declare\s+)?enum\s+([A-Za-z_$][\w$]*)/gm
  },
  {
    family: 'js',
    kind: 'const',
    re: /^[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=/gm
  },
  {
    family: 'js',
    kind: 'method',
    re: /^[ \t]+(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[^{;\n]+)?\{\s*$/gm
  },
  {
    family: 'go',
    kind: 'func',
    re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/gm
  },
  { family: 'go', kind: 'type', re: /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface|func|map|\[)/gm },
  { family: 'go', kind: 'var', re: /^(?:var|const)\s+([A-Za-z_]\w*)\s+/gm },
  { family: 'py', kind: 'def', re: /^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm },
  { family: 'py', kind: 'class', re: /^[ \t]*class\s+([A-Za-z_]\w*)/gm },
  {
    family: 'rs',
    kind: 'fn',
    re: /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*)/gm
  },
  { family: 'rs', kind: 'struct', re: /^(?:pub\s+)?(?:struct|enum|trait|type)\s+([A-Za-z_]\w*)/gm },
  {
    family: 'jvm',
    kind: 'method',
    re: /^[ \t]*(?:(?:public|private|protected|static|final|abstract|synchronized|native|default)\s+)+(?:[\w<>[\],.?\s]+)\s+([A-Za-z_]\w*)\s*\(/gm
  },
  {
    family: 'generic',
    kind: 'function',
    re: /^(?:export\s+)?(?:async\s+)?(?:func|fun|def|function)\s+([A-Za-z_$][\w$]*)/gm
  }
]

const JS_EXTS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue'])

function familyOf(rel: string): DeclPattern['family'] | null {
  const ext = rel.split('.').pop()?.toLowerCase() || ''
  if (!SYMBOL_EXTS.has(ext)) return null
  if (JS_EXTS.has(ext)) return 'js'
  if (ext === 'go') return 'go'
  if (ext === 'py') return 'py'
  if (ext === 'rs') return 'rs'
  if (ext === 'java' || ext === 'kt' || ext === 'cs') return 'jvm'
  return 'generic'
}

function lineOffsets(text: string): number[] {
  const offsets = [0]
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) offsets.push(i + 1)
  }
  return offsets
}

function positionOf(offsets: number[], index: number): { line: number; col: number } {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (offsets[mid] <= index) low = mid
    else high = mid - 1
  }
  return { line: low + 1, col: index - offsets[low] + 1 }
}

function collectDeclarations(rel: string, text: string): EditorSymbolDef[] {
  const family = familyOf(rel)
  if (!family) return []
  const offsets = lineOffsets(text)
  const out: EditorSymbolDef[] = []
  for (const pattern of DECL_PATTERNS) {
    if (pattern.family !== family) continue
    pattern.re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pattern.re.exec(text)) !== null) {
      const name = match[1]
      if (!name) continue
      const { line, col } = positionOf(offsets, match.index + match[0].indexOf(name))
      out.push({ rel, name, kind: pattern.kind, line, col })
      if (out.length >= MAX_DECL_PER_FILE) break
    }
  }
  return out
}

async function buildSymbolIndex(root: string): Promise<SymbolIndex> {
  const index = await getFileIndex(root)
  const map = new Map<string, EditorSymbolDef[]>()
  let truncated = false
  let files = 0
  let total = 0
  const candidates = index.items.filter((item) => familyOf(item.rel))
  const limit = Math.min(candidates.length, MAX_SYMBOL_FILES)
  if (candidates.length > MAX_SYMBOL_FILES) truncated = true
  for (let i = 0; i < limit; i += 12) {
    const batch = candidates.slice(i, i + 12)
    const texts = await Promise.all(
      batch.map(async (item) => {
        try {
          const abs = join(root, item.rel)
          const stat = await fs.stat(abs)
          if (stat.size > MAX_INDEX_FILE_BYTES) return null
          return { rel: item.rel, text: await fs.readFile(abs, 'utf8') }
        } catch {
          return null
        }
      })
    )
    for (const item of texts) {
      if (!item) continue
      const defs = collectDeclarations(item.rel, item.text)
      files += 1
      for (const def of defs) {
        const bucket = map.get(def.name)
        if (bucket) bucket.push(def)
        else map.set(def.name, [def])
        total += 1
        if (total >= MAX_SYMBOLS) {
          truncated = true
          break
        }
      }
      if (total >= MAX_SYMBOLS) break
    }
    if (total >= MAX_SYMBOLS) break
  }
  return { builtAt: Date.now(), map, truncated, files }
}

async function getSymbolIndex(root: string): Promise<SymbolIndex> {
  const key = cacheKey(root)
  const hit = symbolIndexCache.get(key)
  if (hit && Date.now() - hit.builtAt < SYMBOL_TTL) return hit
  const pending = symbolIndexPending.get(key)
  if (pending) return pending
  const task = buildSymbolIndex(key)
    .then((index) => {
      symbolIndexCache.set(key, index)
      return index
    })
    .finally(() => symbolIndexPending.delete(key))
  symbolIndexPending.set(key, task)
  return task
}

const KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'return',
  'const',
  'let',
  'var',
  'function',
  'class',
  'new',
  'this',
  'true',
  'false',
  'null',
  'undefined',
  'import',
  'from',
  'export',
  'default',
  'await',
  'async',
  'switch',
  'case',
  'break',
  'continue',
  'try',
  'catch',
  'finally',
  'throw',
  'typeof',
  'interface',
  'type'
])

/** 跳转定义：同文件优先，其次按路径深度与声明类型排序，最多给 20 个候选。 */
export async function definitionOf(
  root: string,
  rel: string,
  word: string,
  line = 1
): Promise<EditorDefinitionResult> {
  const name = (word || '').trim()
  if (!name) return { ok: false, error: '没有识别到符号' }
  if (!/^[A-Za-z_$][\w$]*$/.test(name) || name.length < 2 || KEYWORDS.has(name)) {
    return { ok: false, error: `「${name}」不是可跳转的符号` }
  }
  try {
    const index = await getSymbolIndex(cacheKey(root))
    const defs = (index.map.get(name) || []).slice()
    if (defs.length === 0) {
      return { ok: false, error: index.truncated ? '符号索引已截断，未找到定义' : '没有找到定义' }
    }
    defs.sort((a, b) => score(a) - score(b))
    function score(def: EditorSymbolDef): number {
      let value = def.rel.split('/').length * 10
      if (def.rel !== rel) value += 100
      else value += Math.abs(def.line - line) * 0.01
      if (def.kind === 'const' || def.kind === 'var') value += 5
      if (/\.(test|spec)\.[^.]+$/.test(def.rel) || /(^|\/)tests?\//.test(def.rel)) value += 30
      return value
    }
    const candidates = defs.slice(0, 20)
    if (candidates.length === 1) {
      const only = candidates[0]
      return { ok: true, rel: only.rel, line: only.line, col: only.col, name: only.name }
    }
    return { ok: true, candidates }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 文件被增删后由 IPC 调用，丢掉两份索引，下次访问重建。 */
export function invalidateIndex(root: string): void {
  const key = cacheKey(root)
  fileIndexCache.delete(key)
  symbolIndexCache.delete(key)
}
