/* eslint-disable @typescript-eslint/no-empty-function -- 替身里的空方法是有意为之 */
/**
 * @electron-toolkit/utils 的最小替身。

 *
 * main 模块里有几处用 is.dev 做桌面端专属分支（窗口、浏览器面板），
 * 单测只需要它是「非开发、非 macOS」的常量判断，不碰真实 Electron 主体。
 */
export const is = { dev: false, macOS: false, windows: false, linux: true }

export const electronApp = { setAppUserModelId() {} }

export const optimizer = { watchWindowShortcuts() {} }

export default { is, electronApp, optimizer }
