/**
 * macOS 手动安装脚本回归：路径里带空格、中文、单引号时仍然是合法 bash，
 * 找不到新版本应用时能给出提示并以非 0 退出。
 *
 * 注意：脚本的后半段会真的替换应用并弹系统密码框，所以这里只跑「在提权之前
 * 就会失败」的分支。不要在测试里构造一个「能走到安装步骤」的输入——
 * 脚本会把 /Applications 里真实安装的 Every Buddy 换掉。
 *
 * 运行：node --experimental-strip-types tests/mac-install-script.test.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildMacInstallScript } from '../src/shared/macInstallScript.ts'

let failed = 0

function check(name, fn) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const root = mkdtempSync(join(tmpdir(), 'every-buddy-installer-'))

function writeScript(name, sourceApp, targetApp) {
  const dir = mkdtempSync(join(root, name))
  const file = join(dir, '双击安装更新.command')
  writeFileSync(file, buildMacInstallScript({ sourceApp, targetApp }), { mode: 0o755 })
  return file
}

const tricky = writeScript(
  'tricky',
  '/Users/ttw/Library/Application Support/Every Buddy/updates/extract-1/Every Buddy.app',
  '/Applications/Every Buddy.app'
)

check('生成物没有残留占位符', () => {
  const text = buildMacInstallScript({ sourceApp: '/tmp/a.app', targetApp: '/tmp/b.app' })
  if (text.includes('__SOURCE_APP__') || text.includes('__TARGET_APP__')) {
    throw new Error('还有未替换的占位符')
  }
})

check('路径里的单引号被转义成 shell 片段', () => {
  const text = buildMacInstallScript({ sourceApp: "/tmp/it's.app", targetApp: '/tmp/b.app' })
  if (!text.includes(`SOURCE_APP='/tmp/it'\\''s.app'`)) {
    throw new Error('单引号没有按 POSIX 方式转义')
  }
})

check('脚本通过 bash -n 语法检查', () => {
  const result = spawnSync('/bin/bash', ['-n', tricky], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `退出码 ${result.status}`)
  }
})

check('找不到新版本应用时提示并退出 1（提权之前就返回）', () => {
  const missing = writeScript(
    'missing-source',
    join(root, 'not-there.app'),
    '/Applications/Every Buddy.app'
  )
  const result = spawnSync('/bin/bash', [missing], { encoding: 'utf8', input: '\n' })
  if (result.status !== 1) throw new Error(`期望退出码 1，实际 ${result.status}`)
  if (!result.stdout.includes('找不到解包出来的新版本应用')) {
    throw new Error(`输出里没有提示：${result.stdout}`)
  }
  if (result.stdout.includes('系统密码对话框')) {
    throw new Error('不应该走到提权步骤')
  }
})

/** 从生成物里取出需要 root 的 helper 段，在沙盒里单独验证替换/回滚。 */
function extractHelper(script) {
  const match = script.match(/<<'HELPER_BODY'\n([\s\S]*?)\nHELPER_BODY\n/)
  if (!match) throw new Error('生成物里没有 helper 段')
  const file = join(root, `helper-${Date.now()}-${Math.random().toString(16).slice(2)}.sh`)
  writeFileSync(file, match[1], { mode: 0o700 })
  return file
}

const helper = extractHelper(
  buildMacInstallScript({ sourceApp: '/tmp/a.app', targetApp: '/tmp/b.app' })
)

check('helper 用新应用替换旧应用并清掉备份', () => {
  const base = mkdtempSync(join(root, 'swap-'))
  const sourceApp = join(base, 'new.app')
  const targetApp = join(base, 'Every Buddy.app')
  mkdirSync(sourceApp)
  mkdirSync(targetApp)
  writeFileSync(join(sourceApp, 'version.txt'), 'new')
  writeFileSync(join(targetApp, 'version.txt'), 'old')

  const result = spawnSync('/bin/bash', [helper, targetApp, sourceApp, '501:20'], {
    encoding: 'utf8'
  })
  if (result.status !== 0) throw new Error(result.stderr.trim() || `退出码 ${result.status}`)
  if (readFileSync(join(targetApp, 'version.txt'), 'utf8') !== 'new') {
    throw new Error('目标应用没有被替换')
  }
  if (existsSync(`${targetApp}.previous`)) throw new Error('备份没有清理')
})

check('helper 复制失败时把旧应用放回去', () => {
  const base = mkdtempSync(join(root, 'rollback-'))
  const targetApp = join(base, 'Every Buddy.app')
  mkdirSync(targetApp)
  writeFileSync(join(targetApp, 'version.txt'), 'old')

  const result = spawnSync('/bin/bash', [helper, targetApp, join(base, 'missing.app'), '501:20'], {
    encoding: 'utf8'
  })
  if (result.status === 0) throw new Error('复制失败时不应该成功退出')
  if (readFileSync(join(targetApp, 'version.txt'), 'utf8') !== 'old') {
    throw new Error('旧应用没有回滚')
  }
})

rmSync(root, { recursive: true, force: true })

if (failed > 0) {
  console.log(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
