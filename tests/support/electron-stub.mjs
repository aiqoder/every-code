/* eslint-disable @typescript-eslint/no-empty-function -- 替身里的空方法是有意为之 */
/**
 * Electron 的最小替身：仅实现主进程模块在单测里用到的 app.getPath 和 screen。

 *
 * 路径每次调用时读环境变量，测试可以在加载模块之后再改
 * EVERYCODE_TEST_USERDATA / EVERYCODE_TEST_HOME / EVERYCODE_TEST_APP_PATH。
 * 显示器用 EVERYCODE_TEST_DISPLAYS（JSON）控制，默认一块 1920×1080。
 */
export const app = {
  getPath(name) {
    const userData = process.env.EVERYCODE_TEST_USERDATA || '/tmp/everycode-test-userdata'
    if (name === 'userData') return userData
    if (name === 'home') return process.env.EVERYCODE_TEST_HOME || '/tmp/everycode-test-home'
    return userData
  },
  getAppPath() {
    return process.env.EVERYCODE_TEST_APP_PATH || process.cwd()
  }
}

export const protocol = {
  registerSchemesAsPrivileged() {},
  handle() {}
}

/**
 * 最小 IPC 替身：主进程模块 require ipcMain 来挂通道，
 * 单测里只要能注册、能触发就行（没有真实窗口）。
 */
const listeners = new Map()

export const ipcMain = {
  on(channel, handler) {
    listeners.set(channel, handler)
  },
  once(channel, handler) {
    listeners.set(channel, handler)
  },
  handle() {},
  removeListener(channel) {
    listeners.delete(channel)
  },
  /** 测试用：模拟渲染层回包 */
  emit(channel, payload) {
    const handler = listeners.get(channel)
    handler?.({}, payload)
  }
}

let testWindow = null

/** 默认没有窗口（召唤请求会被判为「界面未运行」）；需要测请求/回包时手动塞一个假窗口。 */
export const BrowserWindow = {
  getAllWindows() {
    return testWindow ? [testWindow] : []
  }
}

/** 测试用：换上一个只有 webContents.send 的假窗口。 */
export function __setTestWindow(win) {
  testWindow = win
}

export const screen = {
  getAllDisplays() {
    const raw = process.env.EVERYCODE_TEST_DISPLAYS
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) return parsed
      } catch {
        // 配置坏了就用默认显示器
      }
    }
    return [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]
  }
}

export default { app, protocol, screen, ipcMain, BrowserWindow }
