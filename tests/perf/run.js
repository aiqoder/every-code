/**
 * 内置工具 / 终端性能基准（一次性跑完，结果打印到 stdout）。
 *
 * 这些模块在运行时依赖 electron 的 `app`（通道判断、数据目录），
 * 这里用一个极简替身把 electron 顶掉，其余逻辑走真实实现。
 *
 * 用法：node tests/perf/run.js [cdpPort] [browserSession]
 *   cdpPort 不打就跳过浏览器部分（内置浏览器没开时没有可连的端口）。
 */
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const BUILD = path.join(os.tmpdir(), 'everycode-perf-build')

function prepareBuild() {
  fs.rmSync(BUILD, { recursive: true, force: true })
  const sources = [
    'src/main/loop/tool/builtin/lib/shell.ts',
    'src/main/loop/tool/jsTool.ts',
    'src/main/loop/tool/index.ts',
    'src/main/loop/tool/builtin/lib/search.ts'
  ]
  // jsTool.ts 的 import.meta 会让 tsc 报 TS1343 并以非零码退出，但产物照常生成，
  // 所以这里不看退出码，直接检查产物是否存在。
  spawnSync(
    path.join(ROOT, 'node_modules/.bin/tsc'),
    [
      ...sources,
      '--outDir',
      BUILD,
      '--module',
      'commonjs',
      '--target',
      'es2022',
      '--moduleResolution',
      'node',
      '--esModuleInterop',
      '--skipLibCheck',
      '--resolveJsonModule'
    ],
    { cwd: ROOT, stdio: 'ignore' }
  )
  if (!fs.existsSync(path.join(BUILD, 'main/loop/tool/jsTool.js'))) {
    throw new Error('tsc 没有产出可用的构建结果')
  }
  // jsTool.ts 用了 import.meta.url，转 CJS 后要换成本文件的 __filename
  const jsTool = path.join(BUILD, 'main/loop/tool/jsTool.js')
  fs.writeFileSync(
    jsTool,
    fs.readFileSync(jsTool, 'utf8').replace('(import.meta.url)', '(__filename)')
  )
  // 转译产物在临时目录，require 不到项目的依赖
  fs.symlinkSync(
    path.join(ROOT, 'node_modules'),
    path.join(path.dirname(BUILD), 'node_modules'),
    'dir'
  )
  return BUILD
}

function run(script, args = [], nodeArgs = []) {
  const result = spawnSync(process.execPath, [...nodeArgs, path.join(__dirname, script), ...args], {
    env: { ...process.env, PERF_BUILD: BUILD, PERF_ROOT: ROOT, EVERYCODE_CHANNEL: 'dev' },
    stdio: 'inherit'
  })
  if (result.status !== 0) console.error(`${script} 退出码 ${result.status}`)
}

// 临时目录里已经有 node_modules 链接时重建会报 EEXIST，先清掉
try {
  fs.unlinkSync(path.join(path.dirname(BUILD), 'node_modules'))
} catch {
  // 本来就没有
}

prepareBuild()
console.log(`\n构建产物：${BUILD}\n`)
run('shell-bench.js')
run('tool-bench.js')
run('memory-bench.js', [], ['--expose-gc'])
if (process.argv[2]) run('browser-bench.js', process.argv.slice(2))
else console.log('（未指定 CDP 端口，跳过内置浏览器基准）')
