/**
 * Electron 的最小替身：仅实现主进程模块在单测里用到的 app.getPath。
 *
 * 路径每次调用时读环境变量，测试可以在加载模块之后再改
 * EVERYCODE_TEST_USERDATA / EVERYCODE_TEST_HOME / EVERYCODE_TEST_APP_PATH。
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

export default { app }
