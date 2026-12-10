/**
 * 应用窗口的地址闸门（纯函数，便于单测）。
 *
 * 主窗口和详情面板的独立窗口都应该只待在应用自己的页面上：开发态是 Vite 服务，
 * 打包后是 file://。AI 通过 agent-browser / CDP 打开网页时会把「第一个 page target」
 * 当成浏览器，也就是这两个窗口本身——不拦就会把聊天界面整个导航走，用户回来只看到
 * 一个网页。这里只负责判断「这次导航是不是要跑出去」，拦下后的动作（在详情面板
 * 里开标签、把窗口拉回应用界面）由主进程的 shellGuard 做。
 */

/** 规范化地址：缺协议补 https://，只放行 http(s)。非法返回 null。 */
export function normalizeBrowserUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  // 像「localhost:5173」「example.com」这种没有协议的一律按 https 处理
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

/** 开发态的渲染层地址（electron-vite 注入），打包后为空。 */
function devRendererUrl(): string {
  return (process.env['ELECTRON_RENDERER_URL'] || '').trim()
}

function originOf(raw: string): string {
  try {
    return new URL(raw).origin
  } catch {
    return ''
  }
}

/**
 * 这个地址是不是应用窗口自己该待的地方。
 *
 * - file:（打包后）、ecfile: / ecpkg:（编辑器预览、插件配置页）、devtools:、about: 都算
 * - 开发态的 Vite 地址（按 origin 比较，带不带 hash / query 都放行）
 * - 其余 http(s) 一律不算：那是网页，应该进详情面板
 */
export function isAppShellUrl(raw: string, devUrl = devRendererUrl()): boolean {
  const text = (raw || '').trim()
  if (!text) return true
  const lower = text.toLowerCase()
  if (lower === 'about:blank') return true
  for (const scheme of ['file:', 'devtools:', 'ecfile:', 'ecpkg:', 'blob:', 'data:']) {
    if (lower.startsWith(scheme)) return true
  }
  const devOrigin = originOf(devUrl)
  if (devOrigin && lower.startsWith('http') && originOf(text) === devOrigin) return true
  return false
}

export interface AppShellNavDecision {
  /** 要不要拦下这次导航 */
  intercept: boolean
  /** 拦下后交给详情面板的地址（已规范化）；拿不到就是空串 */
  url: string
}

/**
 * 判断应用窗口的一次导航：跑出去的 http(s) 要拦，拦下来时给出可打开的地址。
 * 非 http(s) 的协议（javascript:、file: 等）交给 Electron 自己的策略处理，这里不掺和。
 */
export function decideAppShellNavigation(
  raw: string,
  devUrl = devRendererUrl()
): AppShellNavDecision {
  const text = (raw || '').trim()
  if (!text || isAppShellUrl(text, devUrl)) return { intercept: false, url: '' }
  if (!/^https?:\/\//i.test(text)) return { intercept: false, url: '' }
  return { intercept: true, url: normalizeBrowserUrl(text) ?? '' }
}
