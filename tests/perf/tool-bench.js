/**
 * 内置工具基准：分发开销、大文件 read 的耗时与内存、grep/find 的扫描成本。
 */
/* eslint-disable @typescript-eslint/no-empty-function -- electron 替身只需要占位 */
const path = require('path')
const fs = require('fs')
const os = require('os')
const Module = require('module')

const BUILD = process.env.PERF_BUILD
const WORKSPACE = process.env.PERF_ROOT

const electronStub = {
  app: {
    isPackaged: false,
    getPath: (name) =>
      name === 'appData' ? path.join(os.homedir(), 'Library/Application Support') : os.tmpdir(),
    getAppPath: () => WORKSPACE,
    setName() {},
    setPath() {},
    on() {},
    once() {},
    whenReady: () => Promise.resolve(),
    commandLine: { hasSwitch: () => false, appendSwitch() {} }
  },
  ipcMain: { handle() {}, on() {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  webContents: { fromId: () => null },
  session: { fromPartition: () => ({ setUserAgent() {} }) },
  WebContentsView: class {},
  shell: {}
}
const originalLoad = Module._load
Module._load = function (request) {
  if (request === 'electron') return electronStub
  return originalLoad.apply(this, arguments)
}

const jsTool = require(path.join(BUILD, 'main/loop/tool/jsTool.js'))
const toolIndex = require(path.join(BUILD, 'main/loop/tool/index.js'))
const search = require(path.join(BUILD, 'main/loop/tool/builtin/lib/search.js'))

function timeSync(fn, rounds) {
  const times = []
  for (let i = 0; i < rounds; i++) {
    const started = process.hrtime.bigint()
    fn()
    times.push(Number(process.hrtime.bigint() - started) / 1e6)
  }
  times.sort((a, b) => a - b)
  return times[Math.floor(times.length / 2)]
}

async function timeAsync(fn, rounds) {
  const times = []
  let last
  for (let i = 0; i < rounds; i++) {
    const started = process.hrtime.bigint()
    last = await fn()
    times.push(Number(process.hrtime.bigint() - started) / 1e6)
  }
  times.sort((a, b) => a - b)
  return { median: times[Math.floor(times.length / 2)], last }
}

;(async () => {
  const scan = jsTool.inspectJsTools()
  console.log(
    `本机工具 ${scan.tools.length} 个（内置 ${scan.tools.filter((t) => t.source === 'builtin').length}）`
  )

  console.log('\n== 工具分发开销 ==')
  console.log(
    `inspectJsTools()            ${timeSync(() => jsTool.inspectJsTools(), 300).toFixed(2)}ms`
  )
  console.log(
    `findJsTool('read')          ${timeSync(() => jsTool.findJsTool('read'), 300).toFixed(2)}ms`
  )
  console.log(
    `findJsTool(名字不存在→扫包)  ${timeSync(() => jsTool.findJsTool('no_such_tool'), 100).toFixed(2)}ms`
  )
  const readSmall = await timeAsync(
    () => toolIndex.runTool('read', { path: 'package.json' }, { workspace: WORKSPACE }),
    200
  )
  console.log(
    `runTool('read' 3KB)         ${readSmall.median.toFixed(2)}ms（含 environ 注入与读盘）`
  )

  console.log('\n== read 大文件 ==')
  const big = path.join(os.tmpdir(), 'everycode-perf-big.log')
  if (!fs.existsSync(big)) {
    const line = `${'x'.repeat(97)}\n`
    const fd = fs.openSync(big, 'w')
    for (let i = 0; i < 320000; i++) fs.writeSync(fd, line)
    fs.closeSync(fd)
  }
  console.log(`样本 ${(fs.statSync(big).size / 1024 / 1024).toFixed(1)}MB`)
  for (const limit of [undefined, 2000, 50]) {
    const before = process.memoryUsage().heapUsed
    const started = Date.now()
    const out = await toolIndex.runTool('read', { path: big, limit }, { workspace: os.tmpdir() })
    const heap = (process.memoryUsage().heapUsed - before) / 1024 / 1024
    console.log(
      `limit=${String(limit ?? '默认').padEnd(4)} ${String(Date.now() - started).padStart(3)}ms  返回 ${out.length} 字符  堆增长 ${heap.toFixed(1)}MB`
    )
  }

  console.log('\n== grep / find ==')
  let started = Date.now()
  await search.runGrep({ pattern: 'zzz_not_exist_zzz', limit: 100 }, WORKSPACE)
  console.log(`grep 全仓无命中（读遍所有文件） ${Date.now() - started}ms`)
  started = Date.now()
  await search.runGrep({ pattern: 'function', path: 'node_modules', limit: 100 }, WORKSPACE)
  console.log(`grep node_modules 命中上限     ${Date.now() - started}ms`)
  started = Date.now()
  const found = await search.runFind({ pattern: '*', path: 'node_modules' }, WORKSPACE)
  console.log(
    `find node_modules（上限 1000）  ${Date.now() - started}ms，返回 ${found.split('\n').length} 条`
  )
  process.exit(0)
})()
