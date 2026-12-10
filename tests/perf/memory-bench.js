/**
 * 内存基准：AI 执行链路里的常驻内存与峰值。
 * 用 --expose-gc 跑，先回收再采样，避免把垃圾算进去。
 *
 * 用法：node --expose-gc tests/perf/memory-bench.js
 */
/* eslint-disable @typescript-eslint/no-empty-function -- electron 替身只需要占位 */
const path = require('path')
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

const shell = require(path.join(BUILD, 'main/loop/tool/builtin/lib/shell.js'))
const toolIndex = require(path.join(BUILD, 'main/loop/tool/index.js'))

function gc() {
  if (global.gc) global.gc()
}

function sample() {
  gc()
  const m = process.memoryUsage()
  return { heap: m.heapUsed / 1024 / 1024, rss: m.rss / 1024 / 1024 }
}

function mb(n) {
  return n.toFixed(1)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

;(async () => {
  const base = sample()
  console.log(`基线             堆 ${mb(base.heap)}MB  RSS ${mb(base.rss)}MB`)

  // 1. 前台 13MB 输出跑完是否释放
  await shell.runShellExec({ command: 'seq 1 2000000', description: 'mem-fg' }, WORKSPACE)
  const afterForeground = sample()
  console.log(
    `前台 13MB 输出后  堆 ${mb(afterForeground.heap)}MB（+${mb(afterForeground.heap - base.heap)}）  RSS ${mb(
      afterForeground.rss
    )}MB`
  )

  // 2. 6 个后台任务各 2MB 输出，都保留 30 分钟
  const ids = []
  for (let i = 0; i < 6; i++) {
    const raw = await shell.runShellExec(
      { command: 'seq 1 300000', description: `mem-bg-${i}`, run_in_background: true },
      WORKSPACE
    )
    ids.push(JSON.parse(raw).shell_id)
  }
  await wait(1500)
  const afterBackground = sample()
  const sizes = ids.map((shellId) => {
    const body = JSON.parse(shell.runBashOutput({ shell_id: shellId }, WORKSPACE))
    return `${body.status}/${(body.output_bytes / 1024 / 1024).toFixed(1)}MB`
  })
  console.log(
    `6 个后台任务后    堆 ${mb(afterBackground.heap)}MB（+${mb(
      afterBackground.heap - afterForeground.heap
    )}，约 ${mb((afterBackground.heap - afterForeground.heap) / 6)}MB/个）  ${sizes.join(' ')}`
  )

  // 杀掉后台任务，看保留的内存能不能立刻回收
  for (const shellId of ids) shell.runKillShell({ shell_id: shellId }, WORKSPACE)
  const afterKill = sample()
  console.log(
    `kill 6 个后台后   堆 ${mb(afterKill.heap)}MB（比保留时 ${mb(
      afterKill.heap - afterBackground.heap
    )}MB）`
  )

  // 3. filter 读大落盘文件：20MB 一次读进内存
  const bigRaw = await shell.runShellExec(
    { command: 'seq 1 3000000', description: 'mem-spool', run_in_background: true },
    WORKSPACE
  )
  const bigId = JSON.parse(bigRaw).shell_id
  await wait(2500)
  const beforeFilter = sample()
  const filtered = JSON.parse(
    shell.runBashOutput({ shell_id: bigId, filter: '3000000' }, WORKSPACE)
  )
  const peak = process.memoryUsage().heapUsed / 1024 / 1024
  const afterFilter = sample()
  console.log(
    `filter 查 20MB 落盘 峰值 ${mb(peak)}MB（+${mb(peak - beforeFilter.heap)}）→ 回收后 ${mb(
      afterFilter.heap
    )}MB  命中 ${filtered.output.includes('3000000') ? '是' : '否'}`
  )

  // 4. 六个用户终端各保留 80 万字符（用随机内容，避免 V8 复用同一份底层字符串）
  const crypto = require('crypto')
  const beforeBuffer = sample()
  const buffers = []
  for (let i = 0; i < 6; i++) buffers.push(crypto.randomBytes(600000).toString('base64'))
  const withBuffers = sample()
  console.log(
    `6 个终端缓冲区    堆 +${mb(withBuffers.heap - beforeBuffer.heap)}MB（每份 80 万字符）`
  )
  buffers.length = 0

  // 5. read 30MB 的峰值
  const big = path.join(os.tmpdir(), 'everycode-perf-big.log')
  const fs = require('fs')
  if (!fs.existsSync(big)) {
    const fd = fs.openSync(big, 'w')
    for (let i = 0; i < 320000; i++) fs.writeSync(fd, `${'x'.repeat(97)}\n`)
    fs.closeSync(fd)
  }
  const beforeRead = sample()
  const readResult = await toolIndex.runTool('read', { path: big }, { workspace: os.tmpdir() })
  const readPeak = process.memoryUsage().heapUsed / 1024 / 1024
  const afterRead = sample()
  console.log(
    `read 30MB 文件    峰值 +${mb(readPeak - beforeRead.heap)}MB → 回收后 +${mb(
      afterRead.heap - beforeRead.heap
    )}MB（返回 ${readResult.length} 字符）`
  )

  shell.runKillShell({ shell_id: bigId }, WORKSPACE)
  fs.rmSync(big, { force: true })
  process.exit(0)
})()
