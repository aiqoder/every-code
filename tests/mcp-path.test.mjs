/**
 * MCP stdio PATH 补齐回归：打包后的 GUI 应用 PATH 受限，npx/node 装在用户目录里会 spawn ENOENT。
 * 这里只验证 PATH 合并规则和取到的路径形状，不依赖具体机器上装了哪些工具。
 * 运行：node tests/mcp-path.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const { mergePath, existingPath, buildStdioEnv, systemPath, resetSystemPathCache } = await import(
  pathToFileURL(join(root, 'src/main/loop/mcp/env.ts')).href
)

let passed = 0
function check(name, ok) {
  assert.ok(ok, name)
  passed += 1
  console.log(`ok - ${name}`)
}

// 1. 合并：去空、去重、保序
const merged = mergePath(['/a:/b', '', '/b:/c'])
check('去空去重后保序', merged === ['/a', '/b', '/c'].join(delimiter))

// 2. 单段输入不重复拼接分隔符
check('空片段不产生分隔符', mergePath(['', ' ', '/a']) === '/a')

// 3. systemPath 至少包含进程 PATH，且目录都真实存在（不把不存在的目录塞进去会让子进程查找变慢）
resetSystemPathCache()
const path = await systemPath()
check('PATH 非空', path.length > 0)
const dirs = path.split(delimiter).filter(Boolean)
check('PATH 已去重', new Set(dirs).size === dirs.length)

check(
  '包含进程原有 PATH 中存在的目录',
  existingPath(process.env.PATH || '')
    .split(delimiter)
    .filter(Boolean)
    .every((dir) => dirs.includes(dir))
)
check(
  '补齐后的目录都真实存在',
  dirs.every((dir) => existsSync(dir))
)

// 4. 终端里能找到 npx 时，它所在目录必须出现在补齐后的 PATH 里（ENOENT 就是缺这一条）
if (process.platform !== 'win32') {
  let npxPath
  try {
    npxPath = execFileSync('/usr/bin/which', ['npx'], { encoding: 'utf8' }).trim()
  } catch {
    npxPath = ''
  }
  if (npxPath) check('npx 所在目录已在 PATH 中', dirs.includes(dirname(npxPath)))
}

// 5. SDK 默认环境里本来就带 GUI 那份残缺 PATH，必须整段换掉，不能因为「有 PATH」跳过补齐
const minimal = '/usr/bin:/bin:/usr/sbin:/sbin'
const stdioEnv = await buildStdioEnv({ PATH: minimal, HOME: process.env.HOME || '' }, {})
check(
  '默认环境里的残缺 PATH 被补齐',
  stdioEnv.PATH !== minimal && stdioEnv.PATH.includes(minimal.split(delimiter)[0])
)
check(
  '补齐后不再是 GUI 那份 PATH',
  stdioEnv.PATH.split(delimiter).length > minimal.split(delimiter).length
)
check('其余默认环境变量保留', stdioEnv.HOME === process.env.HOME || stdioEnv.HOME === '')

// 6. 用户显式配了 PATH 就听用户的，不再覆盖
const userEnv = await buildStdioEnv({ PATH: minimal }, { PATH: '/custom/bin' })
check('用户配置的 PATH 优先', userEnv.PATH === '/custom/bin')

console.log(`\n${passed} checks passed`)
