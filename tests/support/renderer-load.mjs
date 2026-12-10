import { createServer } from 'vite'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..', '..')
const renderer = resolve(repo, 'src/renderer/src')

/**
 * 用 Vite 加载渲染层 TS/组合式模块，并把「会碰网络/其它商店」的依赖换成替身。
 * 只用于渲染层纯逻辑单元，不跑真实 UI。
 */
export async function withRendererModules(entries, fn) {
  const server = await createServer({
    configFile: false,
    root: repo,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true },
    optimizeDeps: { noDiscovery: true },
    resolve: {
      alias: [
        { find: '@/api/conversations', replacement: resolve(here, 'fakes/conversations.mjs') },
        { find: '@/stores/chatRunStore', replacement: resolve(here, 'fakes/chatRun.mjs') },
        { find: '@/stores/sessionStore', replacement: resolve(here, 'fakes/session.mjs') },
        // 同一目录下的相对引用（子运行商店用的是 './chatRunStore'）
        { find: /^\.\/chatRunStore$/, replacement: resolve(here, 'fakes/chatRun.mjs') },
        { find: /^\.\/sessionStore$/, replacement: resolve(here, 'fakes/session.mjs') },
        { find: '@shared', replacement: resolve(repo, 'src/shared') },
        { find: '@', replacement: renderer }
      ]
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
