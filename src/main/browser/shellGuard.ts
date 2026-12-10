import { webContents, type WebContents } from 'electron'
import { BrowserChannel, type BrowserPanelOpenEvent } from '../../shared/browser'
import { decideAppShellNavigation } from './appShell'

/**
 * 把「AI 打开网页」落到详情面板。
 *
 * agent-browser（以及任何 CDP 客户端）连上来以后，默认会把第一个 page target 当浏览器，
 * 也就是应用主界面。AI 执行 `agent-browser open <url>` 时，被导航的是聊天窗口本身：
 * 界面没了、详情面板也不会出现网页。所以应用窗口上加一道闸门，一旦要跑出去，
 * 就把地址转给详情面板，让网页在面板里打开。
 *
 * 两种导航都要管：
 * - 渲染层主动跳转（点普通链接、location.href）走 will-navigate，直接 preventDefault；
 * - 程序发起的导航（CDP Page.navigate / loadURL）不经过 will-navigate，只能在
 *   did-start-navigation 里拦。注意不能在这个回调里同步 stop()——Electron 44 会把
 *   主进程直接打崩（SIGTRAP）；挪到 setImmediate 里停，既不会崩，也能在提交前
 *   把导航扼掉，旧页面原地保留，不会出现错误页。
 */

/** 同一个地址短时间内只转一次：一次导航可能触发多次事件。 */
const lastRequestAt = new Map<string, number>()
const DEDUPE_MS = 1500

function appWindows(): WebContents[] {
  return webContents
    .getAllWebContents()
    .filter((wc) => !wc.isDestroyed() && wc.getType() === 'window')
}

/** 请求详情面板打开一个网页；面板不在（窗口还没加载完）就静默丢掉。 */
export function openPageInPanel(url: string): void {
  if (!url) return
  const now = Date.now()
  const last = lastRequestAt.get(url) || 0
  if (now - last < DEDUPE_MS) return
  lastRequestAt.set(url, now)
  if (lastRequestAt.size > 32) {
    for (const [key, at] of lastRequestAt) {
      if (now - at > DEDUPE_MS * 4) lastRequestAt.delete(key)
    }
  }
  const payload: BrowserPanelOpenEvent = { url }
  for (const wc of appWindows()) {
    try {
      wc.send(BrowserChannel.openInPanel, payload)
    } catch {
      // 窗口正在销毁：忽略
    }
  }
}

/**
 * 给应用窗口装导航闸门。要在窗口创建后、加载页面前调用。
 */
export function guardAppShellNavigation(target: WebContents): void {
  // 渲染层主动跳转：可取消，先挡掉，省得再发请求。
  target.on('will-navigate', (event, url) => {
    const decision = decideAppShellNavigation(url)
    if (!decision.intercept) return
    event.preventDefault()
    openPageInPanel(decision.url)
  })

  // 程序发起的导航：交给下一拍停，不能同步 stop。
  target.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
    if (!isMainFrame) return
    const decision = decideAppShellNavigation(url)
    if (!decision.intercept) return
    setImmediate(() => {
      try {
        if (!target.isDestroyed()) target.stop()
      } catch {
        // 窗口正在销毁：忽略
      }
      openPageInPanel(decision.url)
    })
  })
}
