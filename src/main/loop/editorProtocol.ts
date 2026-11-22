import { protocol } from 'electron'
import { randomBytes } from 'crypto'
import { createReadStream, statSync } from 'fs'
import { Readable } from 'stream'
import { inside, mimeOf } from './editorFs'

/**
 * 预览用的只读文件协议。
 *
 * URL 形如 `ecfile://local/<token>/<rel>`：token 由主进程按工作目录签发，
 * URL 里不出现绝对路径，协议层只认 token，天然限制了能读的范围。
 * 支持 Range 206，视频拖动进度条和大 PDF 分段读都靠它。
 */

export const fileScheme = 'ecfile'
const fileHost = 'local'
/** 内置静态资源（pdfjs 的 cmaps / 标准字体）走第二个 host，不需要 token。 */
const assetHost = 'asset'

/** 内置资源根：cmaps 与 standard_fonts 两个目录，由主进程在注册时传入。 */
export interface EditorAssets {
  cmaps: string
  fonts: string
}

let assets: EditorAssets | null = null

const tokenRoots = new Map<string, string>()
const rootTokens = new Map<string, string>()

/** 给渲染进程签发/复用某个目录的 token。目录不存在返回空串。 */
export function ensureRootToken(root: string): string {
  if (!root) return ''
  let real: string
  try {
    const stat = statSync(root)
    if (!stat.isDirectory()) return ''
    real = root
  } catch {
    return ''
  }
  const existed = rootTokens.get(real)
  if (existed) return existed
  const token = randomBytes(12).toString('hex')
  tokenRoots.set(token, real)
  rootTokens.set(real, token)
  return token
}

/** 必须在 app ready 之前调用。stream: true 是 video/audio 流式播放的前提。 */
export function registerEditorScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: fileScheme,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ])
}

/** 在 app ready 之后调用。assets 指向随包分发的 pdfjs 资源目录。 */
export function registerEditorProtocol(next?: EditorAssets): void {
  assets = next || null
  protocol.handle(fileScheme, async (request) => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return deny(405, '只读协议')
      }
      const url = new URL(request.url)
      // 插件配置界面跑在 ecpkg:// 沙箱里，不允许它借这个协议读工作目录或内置资源。
      const origin = (request as unknown as { initiatorOrigin?: string }).initiatorOrigin || ''
      if (origin.startsWith('ecpkg://')) return deny(403, '无权访问')
      if (url.hostname === assetHost) return serveAsset(request, url)
      if (url.hostname !== fileHost) return deny(404, '文件不存在')

      const segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map((part) => decodeURIComponent(part))
      if (segments.length < 2) return deny(404, '文件不存在')
      if (segments.some((part) => part === '..' || part === '.' || part.includes('\0'))) {
        return deny(404, '文件不存在')
      }
      const token = segments.shift() || ''
      const root = tokenRoots.get(token)
      if (!root) return deny(404, '文件不存在')
      const abs = inside(root, segments.join('/'))
      if (!abs) return deny(404, '文件不存在')

      let stat
      try {
        stat = statSync(abs)
      } catch {
        return deny(404, '文件不存在')
      }
      if (!stat.isFile()) return deny(404, '文件不存在')

      const size = stat.size
      const type = mimeOf(abs)
      const baseHeaders: Record<string, string> = {
        'content-type': type,
        'accept-ranges': 'bytes',
        // 编辑器里的内容可能刚改过，一律不缓存，避免预览看到旧文件。
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': '*',
        'access-control-expose-headers': 'content-length, content-range, accept-ranges'
      }

      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers: baseHeaders })
      }

      const range = parseRange(request.headers.get('range'), size)
      if (range === 'invalid') {
        return new Response('', {
          status: 416,
          headers: { ...baseHeaders, 'content-range': `bytes */${size}` }
        })
      }
      if (range) {
        const { start, end } = range
        const length = end - start + 1
        const headers = {
          ...baseHeaders,
          'content-length': String(length),
          'content-range': `bytes ${start}-${end}/${size}`
        }
        const stream = Readable.toWeb(createReadStream(abs, { start, end }))
        return new Response(stream as unknown as BodyInit, { status: 206, headers })
      }

      const headers = { ...baseHeaders, 'content-length': String(size) }
      const stream = Readable.toWeb(createReadStream(abs))
      return new Response(stream as unknown as BodyInit, { status: 200, headers })
    } catch {
      return deny(500, '读取失败')
    }
  })
}

/**
 * 内置资源：`ecfile://asset/cmaps/xxx.bcmap`、`ecfile://asset/fonts/xxx.pfb`。
 * 只允许这两个分组，不接 token，便于 pdfjs 直接拿固定 URL。
 */
function serveAsset(request: Request, url: URL): Response {
  if (!assets) return deny(404, '资源未就绪')
  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part))
  if (segments.length < 2) return deny(404, '文件不存在')
  if (segments.some((part) => part === '..' || part === '.' || part.includes('\0'))) {
    return deny(404, '文件不存在')
  }
  const group = segments.shift()
  const dir = group === 'cmaps' ? assets.cmaps : group === 'fonts' ? assets.fonts : ''
  if (!dir) return deny(404, '文件不存在')
  const abs = inside(dir, segments.join('/'))
  if (!abs) return deny(404, '文件不存在')
  let stat
  try {
    stat = statSync(abs)
  } catch {
    return deny(404, '文件不存在')
  }
  if (!stat.isFile()) return deny(404, '文件不存在')
  const headers: Record<string, string> = {
    'content-type': mimeOf(abs),
    'content-length': String(stat.size),
    // 随包资源不会变，长缓存省掉每次打开 PDF 的重复请求
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'access-control-allow-origin': '*'
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  const stream = Readable.toWeb(createReadStream(abs))
  return new Response(stream as unknown as BodyInit, { status: 200, headers })
}

/** 解析 `bytes=start-end` 与后缀形式 `bytes=-N`；非法返回 'invalid'。 */ function parseRange(
  header: string | null,
  size: number
): { start: number; end: number } | 'invalid' | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return 'invalid'
  let start: number
  let end: number
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd ? Number(rawEnd) : size - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid'
  if (start >= size) return 'invalid'
  end = Math.min(end, size - 1)
  if (end < start) return 'invalid'
  return { start, end }
}

function deny(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
  })
}
