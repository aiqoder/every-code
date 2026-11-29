/**
 * shell_exec 的 PATH 补齐回归。
 *
 * 打包后的应用由 Finder / Dock 启动，PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin：
 * tty 路径靠 `shell -l -c` 读 profile，把 nvm / fnm 装在 .zshrc 里的用户拿不到；
 * 管道兜底路径更直接——`sh -c` 不读任何 profile，命令里的 node / npm 全是
 * "command not found"。这里把进程 PATH 压成那份最小清单，验证两条路径都能跑 node。
 *
 * 运行：node tests/shell-exec-path.test.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  — ${detail}` : ''}`)
}

async function main() {
  const workspace = mkdtempSync(join(tmpdir(), 'everycode-shell-path-'))

  await withMainModules(
    { shell: '/src/main/loop/tool/builtin/lib/shell.ts', env: '/src/main/loop/mcp/env.ts' },
    async ({ shell, env }) => {
      const original = process.env.PATH
      const minimal = '/usr/bin:/bin:/usr/sbin:/sbin'
      process.env.PATH = minimal
      env.resetSystemPathCache()
      try {
        const run = async (command) => JSON.parse(await shell.runShellExec({ command }, workspace))

        const version = await run('node -v')
        check(
          '最小 PATH 下 node 可执行',
          version.exit_code === 0,
          JSON.stringify(version).slice(0, 300)
        )
        check('输出里是 node 版本号', /v\d+\./.test(version.output), version.output)
        console.log(`    （本次走的是 ${version.tty ? 'pty' : '管道'} 路径）`)

        const childPath = await run('node -p "process.env.PATH"')
        const dirs = String(childPath.output || '')
          .trim()
          .split(delimiter)
          .filter(Boolean)
        check('子进程 PATH 已补齐', dirs.length > minimal.split(delimiter).length, childPath.output)
        check('系统目录仍在 PATH 里', dirs.includes('/usr/bin'))
        // node 所在目录（Homebrew / nvm / fnm 等）必须在里面，否则就是没补上
        const nodeDir = (await env.systemPath())
          .split(delimiter)
          .find((dir) => dir && dir !== '/usr/bin' && dir !== '/bin')
        check('PATH 里带上了用户终端的目录', !nodeDir || dirs.includes(nodeDir), String(nodeDir))

        const failures = await run('npm -v')
        check(
          'npm 也能被找到（不再 command not found）',
          failures.exit_code === 0 || !/not found/i.test(failures.output),
          failures.output.slice(0, 200)
        )
      } finally {
        process.env.PATH = original
        env.resetSystemPathCache()
      }
    }
  )

  rmSync(workspace, { recursive: true, force: true })

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
