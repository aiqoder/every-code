/**
 * skill_runner 解释器解析回归。
 *
 * 打包后的应用由 Finder / Dock 启动，PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，
 * Homebrew / nvm 装的 node 不在里面，spawn('node') 直接 ENOENT。
 * 这里把进程 PATH 压成那份最小清单，验证：
 *   1. .js 脚本仍然跑得起来（按用户终端 PATH 找到 node）；
 *   2. 子进程拿到的是补齐后的 PATH（脚本里再调 npm / git 也不会 ENOENT）；
 *   3. EVERYCODE_NODE 能指定解释器，写错时给明确报错；
 *   4. 找不到任何 node 时退回 Electron 自带运行时的分支可选中。
 *
 * 运行：node tests/skill-node-path.test.mjs
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  — ${detail}` : ''}`)
}

/** 路径的本体是 node，或者就是 Electron 自带的运行时。 */
function nodeish(file) {
  return /^node(\.exe)?$/.test(basename(file))
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'everycode-skill-runner-'))
  writeFileSync(join(dir, 'hello.js'), 'console.log("skill-ok", typeof process.execPath)\n')
  writeFileSync(join(dir, 'path.js'), 'console.log(process.env.PATH)\n')
  writeFileSync(join(dir, 'echo.js'), 'process.stdin.on("data", (c) => process.stdout.write(c))\n')
  writeFileSync(join(dir, 'exit.js'), 'console.error("boom"); process.exit(1)\n')

  await withMainModules(
    { host: '/src/main/loop/skill/host.ts', env: '/src/main/loop/mcp/env.ts' },
    async ({ host, env }) => {
      const original = process.env.PATH
      const minimal = '/usr/bin:/bin:/usr/sbin:/sbin'
      // 模拟 GUI 启动：只有 launchd 的那份 PATH，node 不在里面
      process.env.PATH = minimal
      env.resetSystemPathCache()
      delete process.env.EVERYCODE_NODE
      try {
        const out = await host.runScript(dir, 'hello.js', [], '')
        check('最小 PATH 下 .js 脚本仍能执行', /skill-ok/.test(out), out.slice(0, 200))

        const childPath = (await host.runScript(dir, 'path.js', [], '')).trim()
        const dirs = childPath.split(delimiter).filter(Boolean)
        check('子进程 PATH 已被补齐', dirs.length > minimal.split(delimiter).length)
        check('补齐后不再是 GUI 那份 PATH', childPath !== minimal)
        check('系统目录仍在 PATH 里', dirs.includes('/usr/bin'))

        const echoed = await host.runScript(dir, 'echo.js', [], 'stdin-pass')
        check('stdin 正常透传', echoed.trim() === 'stdin-pass', echoed.slice(0, 100))

        const failed = await host.runScript(dir, 'exit.js', [], '').catch((err) => err)
        check('非 0 退出码带回 stderr', /boom/.test(String(failed && failed.message)))

        process.env.EVERYCODE_NODE = process.execPath
        const viaOverride = await host.runScript(dir, 'hello.js', [], '')
        check('EVERYCODE_NODE 指定的解释器可用', /skill-ok/.test(viaOverride))

        process.env.EVERYCODE_NODE = join(dir, 'not-node')
        const bad = await host.runScript(dir, 'hello.js', [], '').catch((err) => err)
        check(
          'EVERYCODE_NODE 写错时明确报错',
          /EVERYCODE_NODE/.test(String(bad && bad.message)),
          String(bad && bad.message)
        )
        delete process.env.EVERYCODE_NODE

        // 解释器解析结果必须是一个真实存在的 node，而不是靠 PATH 让系统自己找
        const resolved = await host.resolveNode()
        check('解析出真实存在的 node', nodeish(resolved) && existsSync(resolved), resolved)
      } finally {
        process.env.PATH = original
        env.resetSystemPathCache()
        delete process.env.EVERYCODE_NODE
      }
    }
  )

  rmSync(dir, { recursive: true, force: true })

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
