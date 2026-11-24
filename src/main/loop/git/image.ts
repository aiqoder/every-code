import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import type { GitImageDiffResult, GitImageSide } from '../../../shared/git'
import { inside } from '../editorFs'
import { runGitBuffer } from './runner'

/**
 * 图片（二进制）文件的版本对比。
 *
 * `git diff` 对图片只输出 `Binary files ... differ`，行级补丁没有意义；
 * 这里改为按两侧版本直接取原始字节，转成 data URL 交给渲染层并排展示：
 * 「修改前」取基线（HEAD 或指定提交），「修改后」取暂存区或工作区。
 */

/** 单侧体积上限：超过就不转 data URL，避免把几十 MB 塞进 IPC。 */
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
/** git 读取 blob 时的缓冲上限，比体积上限多留一点余量以便判断「太大」。 */
const MAX_BLOB_BUFFER = MAX_IMAGE_BYTES + 2 * 1024 * 1024

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  avif: 'image/avif'
}

/** 路径是否是可以直接渲染的图片。 */
export function isImagePath(rel: string): boolean {
  return !!IMAGE_MIME[extname(rel).slice(1).toLowerCase()]
}

function mimeOf(rel: string): string {
  return IMAGE_MIME[extname(rel).slice(1).toLowerCase()] || 'application/octet-stream'
}

function toDataUrl(buf: Buffer, rel: string): string {
  return `data:${mimeOf(rel)};base64,${buf.toString('base64')}`
}

const emptySide: GitImageSide = { dataUrl: null, size: 0 }

/** 取某个版本（`HEAD:path` / `:path` / `<oid>:path`）里的图片字节。 */
async function readBlob(root: string, spec: string, rel: string): Promise<GitImageSide> {
  try {
    const { stdout, exitCode } = await runGitBuffer(root, ['show', spec], {
      readonly: true,
      allowExitCodes: [1, 128],
      maxBuffer: MAX_BLOB_BUFFER
    })
    if (exitCode !== 0) return { ...emptySide }
    if (stdout.length > MAX_IMAGE_BYTES) {
      return { dataUrl: null, size: stdout.length, tooLarge: true }
    }
    return { dataUrl: toDataUrl(stdout, rel), size: stdout.length }
  } catch {
    // 版本里没有这条路径（新增文件、无 HEAD 的仓库）都按「不存在」处理。
    return { ...emptySide }
  }
}

/** 取工作区里的当前文件字节。 */
async function readWorktree(root: string, rel: string): Promise<GitImageSide> {
  const abs = inside(root, rel)
  if (!abs) return { ...emptySide }
  try {
    const info = await stat(abs)
    if (!info.isFile()) return { ...emptySide }
    if (info.size > MAX_IMAGE_BYTES) {
      return { dataUrl: null, size: info.size, tooLarge: true }
    }
    const buf = await readFile(abs)
    return { dataUrl: toDataUrl(buf, rel), size: buf.length }
  } catch {
    // 已删除的文件读不到，当作「修改后不存在」。
    return { ...emptySide }
  }
}

export interface ImageDiffOptions {
  /** 读暂存区侧：HEAD ↔ index。 */
  staged?: boolean
  /** 与某个提交比较：<commit> ↔ 工作区。 */
  against?: string
}

/** 图片文件的左右两侧版本对比。 */
export async function imageDiff(
  root: string,
  rel: string,
  opts: ImageDiffOptions = {}
): Promise<GitImageDiffResult> {
  const base: GitImageDiffResult = {
    ok: false,
    rel,
    before: { ...emptySide },
    after: { ...emptySide },
    beforeLabel: opts.against ? opts.against.slice(0, 7) : 'HEAD',
    afterLabel: opts.staged ? '暂存区' : '工作区'
  }
  if (!rel) return { ...base, error: '缺少文件路径' }
  if (!isImagePath(rel)) return { ...base, error: '不是图片文件' }

  try {
    const before = await readBlob(root, `${opts.against || 'HEAD'}:${rel}`, rel)
    const after = opts.staged ? await readBlob(root, `:${rel}`, rel) : await readWorktree(root, rel)
    return { ...base, ok: true, before, after }
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) }
  }
}
