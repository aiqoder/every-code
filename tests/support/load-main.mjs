import { createServer } from 'vite'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..', '..')

/** 用 Vite 的 SSR 管线加载 main 进程 TS 模块，electron 换成本地替身。 */
export async function withMainModules(entries, fn) {
  const server = await createServer({
    configFile: false,
    root: repo,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true },
    optimizeDeps: { noDiscovery: true },
    resolve: {
      alias: {
        electron: resolve(here, 'electron-stub.mjs'),
        // 桌面端工具库在 node 里会去 import 真实 electron，一并换成替身。
        '@electron-toolkit/utils': resolve(here, 'electron-toolkit-stub.mjs')
      }
    }
  })
  try {
    const mods = {}
    for (const [key, path] of Object.entries(entries)) {
      mods[key] = await server.ssrLoadModule(path)
    }
    return await fn(mods)
  } finally {
    await server.close()
  }
}
