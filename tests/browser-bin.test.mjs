/**
 * 内置 agent-browser 的定位回归。
 *
 * 打包后应该用 <resources>/agent-browser/ 里那份，开发态用 node_modules 里的同一版本，
 * 服务端连接器里写的 agent-browser / 全局路径 / npx 形式都要改写到同一份。
 * 这里用 electron 替身跑开发态分支（app.isPackaged 未定义），验证解析顺序与改写规则。
 *
 * 运行：node tests/browser-bin.test.mjs
 */
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) passed += 1
  else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  — ${detail}` : ''}`)
}

await withMainModules(
  { bin: '/src/main/browser/bin.ts', env: '/src/main/loop/mcp/env.ts' },
  async ({ bin, env }) => {
    const resolved = bin.agentBrowserBin()
    check(
      '开发态解析到 node_modules 里的二进制',
      resolved.includes(join('node_modules', 'agent-browser', 'bin', 'agent-browser-')),
      resolved
    )
    check('解析出的文件真实存在', existsSync(resolved), resolved)
    check('目录与可执行文件一致', bin.agentBrowserBinDir() === dirname(resolved))

    const direct = bin.resolveAgentBrowserInvocation('/opt/homebrew/bin/agent-browser', ['mcp'])
    check(
      '全局绝对路径改写成内置二进制',
      direct.command === resolved && direct.args.join(' ') === 'mcp',
      direct.command
    )

    const npx = bin.resolveAgentBrowserInvocation('npx', ['-y', 'agent-browser@0.41.2', 'mcp'])
    check(
      'npx 形式去掉包名与开关',
      npx.command === resolved && npx.args.join(' ') === 'mcp',
      `${npx.command} ${npx.args.join(' ')}`
    )

    const other = bin.resolveAgentBrowserInvocation('npx', [
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '/tmp'
    ])
    check('其他 MCP 连接器不受影响', other.command === 'npx' && other.args.length === 3)

    bin.exposeAgentBrowserBin()
    env.resetSystemPathCache()
    const path = await env.systemPath()
    const dirs = path.split(delimiter).filter(Boolean)
    check('内置目录排在 PATH 最前', dirs[0] === bin.agentBrowserBinDir(), dirs[0])
    check('PATH 里只出现一次', dirs.filter((dir) => dir === bin.agentBrowserBinDir()).length === 1)
  }
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
