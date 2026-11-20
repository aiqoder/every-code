/**
 * 目录 Git 远端探测 —— 回归测试。
 *
 * 运行：node tests/git-remote.test.mjs
 *
 * 覆盖：有 origin 的仓库、只有非 origin 远端、非仓库目录、不存在的路径。
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { withMainModules } from './support/load-main.mjs'

const exec = promisify(execFile)
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

async function git(cwd, args) {
  return (await exec('git', args, { cwd })).stdout.trim()
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'everycode-git-'))

  try {
    const remoteRepo = join(root, 'with-origin')
    await mkdir(remoteRepo, { recursive: true })
    await git(remoteRepo, ['init'])
    await git(remoteRepo, ['remote', 'add', 'origin', 'https://github.com/example/demo.git'])

    const otherRemote = join(root, 'other-remote')
    await mkdir(otherRemote, { recursive: true })
    await git(otherRemote, ['init'])
    await git(otherRemote, ['remote', 'add', 'upstream', 'git@github.com:example/upstream.git'])

    const plain = join(root, 'plain')
    await mkdir(plain, { recursive: true })

    await withMainModules({ git: '/src/main/loop/agent/git.ts' }, async ({ git: mod }) => {
      check(
        '有 origin 时返回 origin 地址',
        (await mod.gitRemoteOf(remoteRepo)) === 'https://github.com/example/demo.git',
        await mod.gitRemoteOf(remoteRepo)
      )
      check(
        '没有 origin 时回落到第一个远端',
        (await mod.gitRemoteOf(otherRemote)) === 'git@github.com:example/upstream.git',
        await mod.gitRemoteOf(otherRemote)
      )
      check('非 Git 目录返回空串', (await mod.gitRemoteOf(plain)) === '')
      check('不存在的路径返回空串', (await mod.gitRemoteOf(join(root, 'missing'))) === '')
      check('空路径返回空串', (await mod.gitRemoteOf('')) === '')
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) process.exitCode = 1
}

await main()
