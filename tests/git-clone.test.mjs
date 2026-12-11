/**
 * 克隆仓库 —— 回归测试。
 *
 * 运行：node tests/git-clone.test.mjs
 *
 * 覆盖：本地 file:// 仓库克隆成功并识别为仓库、目标父目录不存在、地址格式非法、
 * 目标目录非空时失败并回传 git 原文。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
  const root = await mkdtemp(join(tmpdir(), 'everycode-clone-'))

  try {
    // 造一个带一次提交的本地源仓库，file:// 地址能绕开网络。
    const source = join(root, 'source')
    await mkdir(source, { recursive: true })
    await git(source, ['init'])
    await git(source, ['config', 'user.email', 'test@example.com'])
    await git(source, ['config', 'user.name', 'Test'])
    await writeFile(join(source, 'README.md'), '# hello\n', 'utf8')
    await git(source, ['add', '.'])
    await git(source, ['commit', '-m', 'init'])

    const url = pathToFileURL(source).href

    await withMainModules({ repo: '/src/main/loop/git/repo.ts' }, async ({ repo }) => {
      const dest = join(root, 'cloned')
      const ok = await repo.cloneRepository(url, dest)
      check('克隆成功', ok.ok === true, ok.error)
      check('克隆出 .git 目录', existsSync(join(dest, '.git')))
      check('带回仓库信息', ok.repo?.isRepo === true, JSON.stringify(ok.repo))
      check('仓库有分支', Boolean(ok.repo?.branch), ok.repo?.branch)

      const missingParent = await repo.cloneRepository(url, join(root, 'nope', 'dest'))
      check('上级目录不存在时失败', missingParent.ok === false, missingParent.error)

      const badUrl = await repo.cloneRepository('not a url', join(root, 'bad'))
      check('地址格式非法时失败', badUrl.ok === false, badUrl.error)

      const emptyUrl = await repo.cloneRepository('', join(root, 'empty'))
      check('空地址失败', emptyUrl.ok === false, emptyUrl.error)

      const emptyDest = await repo.cloneRepository(url, '')
      check('空目标失败', emptyDest.ok === false, emptyDest.error)

      // 目标目录已存在且有内容：git clone 拒绝，错误原文要能回传。
      const occupied = join(root, 'occupied')
      await mkdir(occupied, { recursive: true })
      await writeFile(join(occupied, 'keep.txt'), 'x', 'utf8')
      const conflict = await repo.cloneRepository(url, occupied)
      check('目标非空时失败', conflict.ok === false, conflict.error)
      check('冲突时不误删已有文件', existsSync(join(occupied, 'keep.txt')))
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    console.error('失败用例：', failed.map((item) => item.name).join('、'))
    process.exitCode = 1
  }
}

await main()
