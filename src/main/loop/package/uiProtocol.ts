import { protocol } from 'electron'
import { readFileSync, statSync } from 'fs'
import { join, resolve, sep } from 'path'
import { recordRoot, findRecord } from './store'
import { uiSdkScript } from './uiSdk'

/**
 * 插件配置界面的加载通道。
 *
 * 宿主只认识一个约定：包内 ui/index.html。页面通过 ecpkg://ui/<包编号>/... 读取，
 * 协议只会映射到该包的 ui 目录，越界、目录、不存在的文件一律 404。页面跑在沙箱
 * iframe 里，没有 Node、没有 preload，读写配置只能走注入的 window.ecpkg。
 */

export const uiScheme = 'ecpkg'
const uiHost = 'ui'
const maxFileBytes = 4 * 1024 * 1024

const mimeTypes: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm'
}

/** 必须在 app ready 之前调用。 */
export function registerUiScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: uiScheme,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
    }
  ])
}

export function packageUiUrl(packageId: string, theme: 'light' | 'dark'): string {
  return `${uiScheme}://${uiHost}/${encodeURIComponent(packageId)}/index.html?ecTheme=${theme}`
}

/** 在 app ready 之后调用。 */
export function registerUiProtocol(): void {
  protocol.handle(uiScheme, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== uiHost) return notFound()
      const segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map((part) => decodeURIComponent(part))
      if (segments.some((part) => part === '..' || part === '.' || part.includes('\0'))) {
        return notFound()
      }
      const id = segments.shift() || ''
      const record = findRecord(id)
      if (!record) return notFound()
      const base = resolve(join(recordRoot(record), 'ui'))
      const abs = resolve(base, ...(segments.length > 0 ? segments : ['index.html']))
      if (abs !== base && !abs.startsWith(base + sep)) return notFound()
      let stat
      try {
        stat = statSync(abs)
      } catch {
        return notFound()
      }
      if (!stat.isFile()) return notFound()
      if (stat.size > maxFileBytes) return notFound()

      const ext = abs.slice(abs.lastIndexOf('.') + 1).toLowerCase()
      const type = mimeTypes[ext] || 'application/octet-stream'
      const bytes = readFileSync(abs)
      const body = ext === 'html' || ext === 'htm' ? injectSdk(bytes.toString('utf8')) : bytes
      return new Response(body as BodyInit, {
        status: 200,
        headers: {
          'content-type': type,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff'
        }
      })
    } catch {
      return notFound()
    }
  })
}

/** 把桥接脚本塞在 <head> 最前面，保证插件自己的脚本执行时 window.ecpkg 已经就绪。 */
function injectSdk(html: string): string {
  const tag = `<script data-ec-sdk>${uiSdkScript}</script>`
  const match = /<head[^>]*>/i.exec(html)
  if (!match || match.index < 0) return tag + html
  const at = match.index + match[0].length
  return html.slice(0, at) + tag + html.slice(at)
}

function notFound(): Response {
  return new Response('插件界面不存在', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
  })
}
