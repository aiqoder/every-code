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

export default { app, screen }
