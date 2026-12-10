/**
 * 终端（shell_exec / pty）基准：直接调用编译后的真实实现，测单条命令开销、
 * 大输出吞吐，以及同步落盘 / 正则对主线程的阻塞（事件循环最大停顿）。
 */
/* eslint-disable @typescript-eslint/no-empty-function -- electron 替身只需要占位 */
const path = require('path')
const Module = require('module')
const os = require('os')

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

function percentile(list, p) {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
}

/** 事件循环卡顿探针：4ms 一跳，记录最大间隔，用来观察同步 IO 阻塞 */
function lagProbe() {
  const state = { max: 0, last: process.hrtime.bigint() }
  const timer = setInterval(() => {
    const now = process.hrtime.bigint()
    const gap = Number(now - state.last) / 1e6
    state.last = now
    if (gap > state.max) state.max = gap
  }, 4)
  return () => {
    clearInterval(timer)
    return state.max
  }
}

async function run(command, extra = {}) {
  const stop = lagProbe()
  const started = process.hrtime.bigint()
  let raw
  try {
    raw = await shell.runShellExec({ command, description: 'bench', ...extra }, WORKSPACE)
  } finally {
    var lag = stop()
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6
  const body = JSON.parse(raw)
  return {
    ms,
    lag,
    chars: (body.output || '').length,
    bytes: body.output_bytes ?? Buffer.byteLength(body.output || ''),
    exit: body.exit_code
  }
}

async function bench(name, command, rounds = 8) {
  const times = []
  let last
  for (let i = 0; i < rounds; i++) {
    last = await run(command)
    times.push(last.ms)
  }
  console.log(
    `${name.padEnd(28)} median ${percentile(times, 0.5).toFixed(0).padStart(5)}ms  p90 ${percentile(
      times,
      0.9
    )
      .toFixed(0)
      .padStart(5)}ms  返回 ${String(last.chars).padStart(7)} 字符  主线程停顿 ${last.lag.toFixed(
      0
    )}ms`
  )
}

;(async () => {
  console.log('== 终端：pty 起一条命令 ==')
  await bench('echo hi（首次含 PATH 探测）', 'echo hi')
  await bench('true', 'true')
  await bench('pwd', 'pwd')
  await bench('node -p 1+1', 'node -p "1+1"', 5)
  await bench('git status --short', 'git status --short', 5)
  await bench('npm --version', 'npm --version', 5)

  console.log('\n== 终端：大输出 ==')
  await bench('seq 1 100000（约 0.6MB）', 'seq 1 100000', 4)
  await bench('seq 1 500000（约 3.3MB）', 'seq 1 500000', 3)
  await bench('seq 1 2000000（约 13MB）', 'seq 1 2000000', 2)
  await bench('yes | head -c 5000000', 'yes | head -c 5000000', 2)

  console.log('\n== 终端：后台任务高输出 ==')
  const stop = lagProbe()
  const started = Date.now()
  const raw = await shell.runShellExec(
    {
      command: 'for i in $(seq 1 60000); do echo "log line $i lorem ipsum dolor sit amet"; done',
      description: 'bg-spam',
      run_in_background: true
    },
    WORKSPACE
  )
  const bg = JSON.parse(raw)
  const startMs = Date.now() - started
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const lag = stop()
  const status = JSON.parse(shell.runBashOutput({ shell_id: bg.shell_id }, WORKSPACE))
  console.log(
    `后台启动 ${startMs}ms  1.5s 后状态 ${status.status}  累计 ${(
      status.output_bytes /
      1024 /
      1024
    ).toFixed(1)}MB  主线程最大停顿 ${lag.toFixed(1)}ms`
  )
  await shell.runKillShell({ shell_id: bg.shell_id }, WORKSPACE)
  process.exit(0)
})()
