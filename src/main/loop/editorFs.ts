import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'fs'
import { dirname, extname, join, resolve, sep } from 'path'

/**
 * 编辑器文件访问的公共底座：路径守卫、忽略目录、扩展名 → 类型/MIME。
 * 编辑器 IPC、预览协议、文件索引都从这里取同一套口径，避免三处各写一份。
 */

/** 文件树、索引、搜索都跳过的目录：依赖、产物、缓存。 */
export const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'out',
  'dist',
  'build',
  '.DS_Store',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.next',
  '.nuxt',
  'coverage',
  '.cache',
  '.idea',
  '.gradle',
  '.pytest_cache',
  '.mypy_cache'
])

/** 校验并返回根目录内的绝对路径；越界或不存在返回 null。 */
export function inside(root: string, rel: string): string | null {
  if (typeof root !== 'string' || !root.trim() || typeof rel !== 'string') return null
  const rootAbs = resolve(root.trim())
  const target = resolve(join(rootAbs, rel))
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) return null
  try {
    // 已存在的路径直接 realpath；新文件校验父目录，防符号链接把写入带出根目录。
    const probe = existsSync(target) ? target : dirname(target)
    const real = realpathSync(probe)
    const realRoot = realpathSync(rootAbs)
    if (real !== realRoot && !real.startsWith(realRoot + sep)) return null
  } catch {
    return null
  }
  return target
}

/** 路径中是否含有忽略目录（索引整树时用来剪枝）。 */
export function hasIgnoredSegment(rel: string): boolean {
  return rel.split('/').some((part) => IGNORED_DIRS.has(part))
}

const KIND_BY_EXT: Record<string, string> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  bmp: 'image',
  ico: 'image',
  svg: 'image',
  mp4: 'video',
  webm: 'video',
  mov: 'video',
  m4v: 'video',
  mkv: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  aac: 'audio',
  flac: 'audio',
  ogg: 'audio',
  opus: 'audio',
  pdf: 'pdf',
  md: 'markdown',
  markdown: 'markdown'
}

/** 已知的二进制后缀：不必读内容就能判定，也省掉误判 UTF-16 的问题。 */
const BINARY_EXT = new Set([
  'zip',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'tar',
  'exe',
  'msi',
  'dmg',
  'pkg',
  'app',
  'dll',
  'so',
  'dylib',
  'bin',
  'wasm',
  'class',
  'jar',
  'pyc',
  'o',
  'a',
  'lib',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'db',
  'sqlite',
  'dat',
  'psd',
  'sketch',
  'fig',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx'
])

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf'
}

export function extOf(name: string): string {
  return extname(name).slice(1).toLowerCase()
}

export function mimeOf(name: string): string {
  const ext = extOf(name)
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

/**
 * 扩展名优先判定类型；未知扩展名再看文件头有没有 NUL。
 * 已知的图片/视频/音频/PDF/文档后缀一律不读内容，避免 UTF-16 被当成二进制。
 */
export function kindOf(abs: string): { kind: string; mime: string; size: number; mtime: number } {
  const name = abs.split(/[\\/]/).pop() || abs
  const ext = extOf(name)
  const stat = statSync(abs)
  const known = KIND_BY_EXT[ext]
  if (known) return { kind: known, mime: mimeOf(name), size: stat.size, mtime: stat.mtimeMs }
  if (BINARY_EXT.has(ext)) {
    return { kind: 'binary', mime: mimeOf(name), size: stat.size, mtime: stat.mtimeMs }
  }
  // 未知后缀：只嗅前 4KB，有 NUL 就当二进制，读 4KB 比整文件读便宜得多。
  if (sniffBinary(abs)) {
    return { kind: 'binary', mime: mimeOf(name), size: stat.size, mtime: stat.mtimeMs }
  }
  return { kind: 'text', mime: mimeOf(name), size: stat.size, mtime: stat.mtimeMs }
}

function sniffBinary(abs: string): boolean {
  let fd: number | null = null
  try {
    fd = openSync(abs, 'r')
    const buf = Buffer.alloc(4096)
    const read = readSync(fd, buf, 0, buf.length, 0)
    return buf.subarray(0, read).includes(0)
  } catch {
    return false
  } finally {
    if (fd != null) closeSync(fd)
  }
}
