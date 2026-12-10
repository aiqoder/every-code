/**
 * 安装包自带配置界面（ui/index.html）的加载通道。
 *
 * 沿用旧插件包的约定：包内页面通过 `ecpkg://ui/<包id>/...` 读取自己的资源，
 * 落点就是包目录里的 `<数据根>/packages/<包id>/<版本>/ui/`（多版本取最高）。
 *
 * 页面跑在沙箱 iframe 里，没有 Node、没有 preload，读写配置只能走注入的
 * window.ecpkg（postMessage 到宿主）。
 */

import { protocol } from 'electron'
import { readFileSync, statSync } from 'fs'
import { resolve, sep } from 'path'
import { packageUiDir } from './packagePaths'
import { uiSdkScript } from './uiSdk'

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
export function registerPackageUiScheme(): void {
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

/**
 * 把 URL 里的 `/ui/<id>/<相对路径>` 解析成本机文件。
 * 返回空串表示不允许读取；导出给测试用，避免为了测路径单独起 Electron。
 */
export function resolvePackageUiFile(segments: string[]): string {
  const parts = segments.map((part) => decodeURIComponent(part))
  if (parts.some((part) => part === '..' || part === '.' || part.includes('\0'))) return ''
  const id = parts.shift() || ''
  if (!id) return ''
  const uiDir = packageUiDir(id)
  if (!uiDir) return ''
  const base = resolve(uiDir)
  const abs = resolve(base, ...(parts.length > 0 ? parts : ['index.html']))
  if (abs !== base && !abs.startsWith(base + sep)) return ''
  return abs
}

/** 在 app ready 之后调用。 */
export function registerPackageUiProtocol(): void {
  protocol.handle(uiScheme, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== uiHost) return notFound()
      const segments = url.pathname.split('/').filter(Boolean)
      const abs = resolvePackageUiFile(segments)
      if (!abs) return notFound()
      let stat
      try {
        stat = statSync(abs)
      } catch {
        return notFound()
      }
      if (!stat.isFile() || stat.size > maxFileBytes) return notFound()

      const ext = abs.slice(abs.lastIndexOf('.') + 1).toLowerCase()
      const type = mimeTypes[ext] || 'application/octet-stream'
      const bytes = readFileSync(abs)
      const body =
        ext === 'html' || ext === 'htm' ? injectPackageUiSdk(bytes.toString('utf8')) : bytes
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

/** 把桥接脚本塞在 <head> 最前面，保证包自己的脚本执行时 window.ecpkg 已经就绪。 */
export function injectPackageUiSdk(html: string): string {
  const tag = `<script data-ec-sdk>${uiSdkScript}</script>`
  const match = /<head[^>]*>/i.exec(html)
  if (!match || match.index < 0) return tag + html
  const at = match.index + match[0].length
  return html.slice(0, at) + tag + html.slice(at)
}

function notFound(): Response {
  return new Response('配置界面不存在', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
  })
}
