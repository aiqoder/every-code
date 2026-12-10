import type { BrowserWindow } from 'electron'

/**
 * 详情面板在「停靠」和「独立窗口」之间搬家的钩子。
 *
 * 浏览器的 WebContentsView 必须挂在真正显示面板的那个窗口上：面板被弹成独立窗口后，
 * 原来挂在主窗口上的页面虽然还在、还活着，但谁也看不见。搬家逻辑在 browser/index.ts，
 * detailWindow.ts 只负责在窗口开了/关了的时候喊一声——用这个回调表避开两个模块的循环依赖。
 */

type Move = (from: BrowserWindow, to: BrowserWindow) => void

let onOpened: Move | null = null
let onClosed: Move | null = null

export function registerBrowserHostHooks(hooks: { opened?: Move; closed?: Move }): void {
  if (hooks.opened) onOpened = hooks.opened
  if (hooks.closed) onClosed = hooks.closed
}

/** 独立窗口出现：把主窗口上的浏览器标签搬过去。 */
export function notifyDetailWindowOpened(from: BrowserWindow, to: BrowserWindow): void {
  onOpened?.(from, to)
}

/** 独立窗口关掉：把标签搬回主窗口，否则页面会跟着那个窗口一起消失。 */
export function notifyDetailWindowClosed(from: BrowserWindow, to: BrowserWindow): void {
  onClosed?.(from, to)
}
