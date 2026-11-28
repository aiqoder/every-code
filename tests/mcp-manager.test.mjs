/**
 * McpManager 回归：用真实 stdio 与 SSE MCP Server（tests/fixtures/）验证
 * 连接 → tools/list 目录 → tools/call 执行 → 禁用关闭 → 错误目录。
 * 运行：node tests/mcp-manager.test.mjs（Node ≥22.18 原生剥离 TS 类型）
 *
 * manager 里有不带后缀的相对导入（./env），原生剥离类型解析不了，
 * 与 package-sync 一样走 Vite SSR 管线加载。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withMainModules } from './support/load-main.mjs'

const here = dirname(fileURLToPath(import.meta.url))

let passed = 0
function check(name, ok) {
  assert.ok(ok, name)
  passed += 1
  console.log(`ok - ${name}`)
}

await withMainModules({ manager: '/src/main/loop/mcp/manager.ts' }, async ({ manager }) => {
  const { syncMcpServers, callMcpTool, closeAllMcp } = manager
  const config = {
    id: 1,
    slug: 'calc',
    transport: 'stdio',
    command: process.execPath,
    args: [join(here, 'fixtures/mcp-add-server.mjs')],
    env: {},
    enabled: true
  }

  try {
    // 1. 连接并拉到目录
    const results = await syncMcpServers([config])
    check('返回一台 Server 的目录', results.length === 1)
    check('连接无错误', results[0].error === '')
    check(
      '目录含 add 工具',
      results[0].tools.some((t) => t.name === 'add')
    )
    check('schema 原样保留', results[0].tools[0].inputSchema?.properties?.a?.type === 'number')

    // 2. 执行工具
    const sum = await callMcpTool('calc', 'add', { a: 2, b: 40 })
    check('tools/call 结果正确', sum.trim() === '42')

    // 3. 重复 sync 复用连接（fingerprint 未变）
    const again = await syncMcpServers([config])
    check('重复同步复用连接', again[0].error === '' && again[0].tools.length === 1)

    // 4. 未连接的 slug 报可读错误
    let miss = ''
    try {
      await callMcpTool('nope', 'add', {})
    } catch (err) {
      miss = err.message
    }
    check('未知 Server 报错可读', miss.includes('nope'))

    // 5. 禁用后连接关闭，调用失败
    const disabled = await syncMcpServers([{ ...config, enabled: false }])
    check('禁用后无目录返回', disabled.length === 0)
    let closed = ''
    try {
      await callMcpTool('calc', 'add', { a: 1, b: 1 })
    } catch (err) {
      closed = err.message
    }
    check('禁用后调用被拒绝', closed.includes('calc'))

    // 6. 连不上的命令：目录带错误而不是抛异常
    const bad = await syncMcpServers([
      { ...config, id: 2, slug: 'bad', command: '/nonexistent/mcp-binary' }
    ])
    check('坏命令返回错误目录', bad.length === 1 && bad[0].error !== '')

    // 7. SSE（旧版 HTTP+SSE）真实服务端：目录与调用都能走通
    const sse = await startSseFixture()
    const sseResults = await syncMcpServers([
      {
        id: 3,
        slug: 'ssecalc',
        transport: 'sse',
        url: `http://127.0.0.1:${sse.port}/sse`,
        enabled: true
      }
    ])
    check('SSE 连接无错误', sseResults.length === 1 && sseResults[0].error === '')
    check(
      'SSE 目录含 add 工具',
      sseResults[0].tools.some((t) => t.name === 'add')
    )
    const sseSum = await callMcpTool('ssecalc', 'add', { a: 7, b: 8 })
    check('SSE tools/call 结果正确', sseSum.trim() === '15')
    sse.child.kill()
  } finally {
    await closeAllMcp()
  }
})

/** 起 SSE fixture 并等它打印 PORT。 */
function startSseFixture() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(here, 'fixtures/mcp-sse-server.mjs')], {
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('SSE fixture 启动超时'))
    }, 15_000)
    child.stdout.on('data', (chunk) => {
      const hit = /PORT=(\d+)/.exec(String(chunk))
      if (hit) {
        clearTimeout(timer)
        resolve({ child, port: Number(hit[1]) })
      }
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

console.log(`\n${passed}/${passed} passed`)
