/**
 * 内置浏览器基准：agent-browser CLI 单条命令、新会话冷启动、Code Mode 整段脚本。
 *
 * 需要一个正在运行的应用实例（内置浏览器已打开过页面），端口从
 * <数据根>/browser-cdp.json 里取。只做只读操作，不会改动用户正在看的页面。
 *
 * 用法：node tests/perf/browser-bench.js <cdpPort> [session]
 */
const { spawn } = require('child_process')
const os = require('os')
const path = require('path')

const BIN = path.join(
  process.env.PERF_ROOT,
  'node_modules/agent-browser/bin',
  process.platform === 'win32' ? 'agent-browser-win32-x64.exe' : `agent-browser-darwin-arm64`
)
const codemode = require(
  path.join(process.env.PERF_BUILD, 'main/loop/tool/builtin/lib/agentBrowser/codemode.js')
)

const port = process.argv[2]
const session = process.argv[3] || 'everycode-browser'

function run(args) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint()
    const child = spawn(BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', (code) =>
      resolve({ ms: Number(process.hrtime.bigint() - started) / 1e6, code, out, err })
    )
    child.on('error', (e) => resolve({ ms: -1, code: -1, out: '', err: String(e) }))
  })
}

const base = ['--cdp', port, '--session', session, '--json']

async function bench(name, args, rounds = 7) {
  const times = []
  let sample = ''
  for (let i = 0; i < rounds; i++) {
    const result = await run(args)
    times.push(result.ms)
    sample = (result.out || result.err).trim()
  }
  times.sort((a, b) => a - b)
  console.log(
    `${name.padEnd(16)} median ${times[Math.floor(times.length / 2)].toFixed(0).padStart(5)}ms  min ${times[0]
      .toFixed(0)
      .padStart(4)}ms  ${Buffer.byteLength(sample)} 字节输出`
  )
}

;(async () => {
  console.log('== 浏览器：单条命令（常驻 daemon）==')
  await bench('get url', [...base, 'get', 'url'])
  await bench('get title', [...base, 'get', 'title'])
  await bench('eval', [...base, 'eval', 'document.title'])
  await bench('snapshot', [...base, 'snapshot'])

  console.log('\n== 浏览器：新会话首条命令（冷启动）==')
  const cold = `perf-cold-${Date.now()}`
  const coldStart = Date.now()
  await run(['--cdp', port, '--session', cold, '--json', 'get', 'url'])
  console.log(`新会话首条 ${Date.now() - coldStart}ms`)
  const warmStart = Date.now()
  await run(['--cdp', port, '--session', cold, '--json', 'get', 'url'])
  console.log(`同会话第二条 ${Date.now() - warmStart}ms`)

  console.log('\n== 浏览器：Code Mode 整段脚本 ==')
  const tabs = { list: () => [], create: () => ({}), close: () => true }
  for (const [name, code] of [
    ['20× get url', 'for (let i=0;i<20;i++){ await browser("get","url") } emit("ok")'],
    ['5× snapshot', 'for (let i=0;i<5;i++){ await browser("snapshot") } emit("ok")']
  ]) {
    const started = Date.now()
    await codemode.runBrowserCodemode(code, {
      bin: BIN,
      port: Number(port),
      session,
      timeoutMs: 120000,
      tabs
    })
    console.log(`${name.padEnd(14)} 整体 ${Date.now() - started}ms`)
  }

  console.log('\n== 浏览器：截图的两种路径 ==')
  const shot1 = await run([...base, 'screenshot', path.join(os.tmpdir(), 'perf-shot.png')])
  console.log(
    `普通截图 ${shot1.ms.toFixed(0)}ms exit=${shot1.code} ${(shot1.err || '').replace(/\s+/g, ' ').slice(0, 80)}`
  )
  const shot2 = await run([
    ...base,
    'screenshot',
    path.join(os.tmpdir(), 'perf-shot-full.png'),
    '--full'
  ])
  console.log(`整页截图 ${shot2.ms.toFixed(0)}ms exit=${shot2.code}`)
  process.exit(0)
})()
