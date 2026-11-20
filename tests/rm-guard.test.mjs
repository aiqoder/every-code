/**
 * rm 工具的路径保护回归。
 *
 * 运行：node --experimental-strip-types tests/rm-guard.test.mjs
 *
 * 分两块：
 * 1. assertDeletable 是纯函数，直接断言「能删 / 不能删」；
 * 2. runRemove 落真实文件系统，验证删除、目录需 recursive、软链接只删链接。
 *    runRemove 在 main 进程目录里、含无后缀相对导入，走 load-main 的 Vite 管线加载。
 */
import { mkdtemp, mkdir, rm as fsRm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertDeletable } from '../src/main/loop/tool/builtin/lib/rmGuard.ts'
import { withMainModules } from './support/load-main.mjs'

let failed = 0

function check(name, fn) {
  try {
    return Promise.resolve(fn()).then(
      () => console.log(`PASS  ${name}`),
      (err) => {
        failed += 1
        console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    )
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
    return Promise.resolve()
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

function denied(target, workspace, env = {}) {
  try {
    assertDeletable(target, workspace, { platform: 'darwin', home: '/Users/demo', ...env })
  } catch {
    return true
  }
  return false
}

function allowed(target, workspace, env = {}) {
  try {
    assertDeletable(target, workspace, { platform: 'darwin', home: '/Users/demo', ...env })
    return true
  } catch (err) {
    throw new Error(`本应放行却拒绝了：${err.message}`, { cause: err })
  }
}

const ws = '/Users/demo/work'

/** runRemove 在 Vite 管线里按需加载一次。 */
let runRemove

await check('工作目录里的普通文件放行', () => {
  allowed('/Users/demo/work/a.txt', ws)
  allowed('/Users/demo/work/src/deep/b.ts', ws)
})

await check('工作目录本身的相对根放行', () => {
  allowed('/Users/demo/work/src', ws)
})

await check('拒绝删除工作目录本身', () => {
  assert(denied('/Users/demo/work', ws), '工作目录不许删')
})

await check('拒绝删除工作目录的上级与祖先', () => {
  assert(denied('/Users/demo', ws), '家目录不许删')
  assert(denied('/Users', ws), '/Users 不许删')
  assert(denied('/', ws), '根目录不许删')
})

await check('拒绝删除工作目录的 .git', () => {
  assert(denied('/Users/demo/work/.git', ws), '.git 不许删')
  assert(denied('/Users/demo/work/.git/objects', ws), '.git 内部也不许删')
})

await check('拒绝系统目录本体与内部', () => {
  for (const target of [
    '/System',
    '/System/Library/x',
    '/usr',
    '/usr/bin/python3',
    '/etc/hosts',
    '/bin/sh',
    '/Library/Preferences',
    '/Applications/X.app',
    '/dev/disk2',
    '/cores'
  ]) {
    assert(denied(target, ws), `${target} 应被拒绝`)
  }
})

await check('拒绝 /tmp 与 /var 本体，但允许其中内容', () => {
  assert(denied('/tmp', ws), '/tmp 本体不许删')
  assert(denied('/var', ws), '/var 本体不许删')
  allowed('/tmp/myjob/out.log', ws)
  allowed('/var/folders/xx/job/cache.bin', ws)
})

await check('拒绝用户主目录与家目录敏感目录', () => {
  for (const target of [
    '/Users/demo',
    '/Users/demo/Documents',
    '/Users/demo/Desktop',
    '/Users/demo/.ssh',
    '/Users/demo/Library',
    '/Users/demo/.every-buddy'
  ]) {
    assert(denied(target, ws), `${target} 应被拒绝`)
  }
})

await check('敏感目录内部的单个文件仍可删', () => {
  allowed('/Users/demo/Documents/old.md', ws)
  allowed('/Users/demo/.ssh/known_hosts2', ws)
})

await check('拒绝另一用户的目录但不越界误伤同级工作区', () => {
  assert(denied('/Users/other', ws), '别人家目录不许删')
  allowed('/Users/demo/code-other/x.txt', ws)
})

await check('Windows 平台同理', () => {
  const win = { platform: 'win32', home: 'C:\\Users\\demo' }
  const winWs = 'C:\\Users\\demo\\work'
  assert(denied('C:\\', winWs, win), '盘根不许删')
  assert(denied('C:\\Windows', winWs, win), 'Windows 目录不许删')
  assert(denied('C:\\Windows\\System32', winWs, win), 'System32 不许删')
  assert(denied('C:\\Users', winWs, win), 'C:\\Users 不许删')
  assert(denied('C:\\Users\\demo', winWs, win), '家目录不许删')
  assert(denied('c:\\users\\demo\\work', winWs, win), '大小写无关的工作目录也不许删')
  allowed('C:\\Users\\demo\\work\\a.txt', winWs, win)
})

await check('工作区落在 /var 临时目录时内部仍可用（真实路径参与判定）', () => {
  const realWs = '/private/var/folders/xx/T/ws'
  assert(
    denied('/private/var/folders/xx/T/ws', '/var/folders/xx/T/ws', { workspaceReal: realWs }),
    '工作区本体仍不许删'
  )
  allowed('/private/var/folders/xx/T/ws/a.txt', '/var/folders/xx/T/ws', { workspaceReal: realWs })
})

await check('空路径与非法字符直接拒绝', () => {
  assert(denied('   ', ws), '空路径必须拒绝')
  assert(denied('/Users/demo/work/a\u0000b', ws), 'NUL 必须拒绝')
})

// ---------- 真实文件系统 ----------

const root = await mkdtemp(join(tmpdir(), 'everycode-rm-'))
const workspace = join(root, 'ws')
const outside = join(root, 'outside')

await check('runRemove：删除普通文件', async () => {
  await mkdir(workspace, { recursive: true })
  const file = join(workspace, 'a.txt')
  await writeFile(file, 'x')
  const out = JSON.parse(await run({ path: 'a.txt' }))
  assert(out.removed === true && out.type === 'file', `返回 ${JSON.stringify(out)}`)
  assert(!existsSync(file), '文件应已删除')
})

await check('runRemove：目录必须显式 recursive', async () => {
  await mkdir(join(workspace, 'sub'), { recursive: true })
  await writeFile(join(workspace, 'sub', 'b.txt'), 'x')
  let err = ''
  try {
    await run({ path: 'sub' })
  } catch (e) {
    err = e instanceof Error ? e.message : String(e)
  }
  assert(err.includes('recursive'), `应提示 recursive，实际：${err}`)
  assert(existsSync(join(workspace, 'sub', 'b.txt')), '未加 recursive 时不能删')
  const out = JSON.parse(await run({ path: 'sub', recursive: true }))
  assert(out.type === 'dir', `返回 ${JSON.stringify(out)}`)
  assert(!existsSync(join(workspace, 'sub')), '加 recursive 后应删除')
})

await check('runRemove：删除工作目录本身被拒', async () => {
  let err = ''
  try {
    await run({ path: '.', recursive: true })
  } catch (e) {
    err = e instanceof Error ? e.message : String(e)
  }
  assert(err.includes('删除被拒绝'), `应带拒绝前缀，实际：${err}`)
  assert(existsSync(workspace), '工作目录不能被删')
})

await check('runRemove：路径不存在给出明确错误', async () => {
  let err = ''
  try {
    await run({ path: 'not-there.txt' })
  } catch (e) {
    err = e instanceof Error ? e.message : String(e)
  }
  assert(err.includes('路径不存在'), `实际：${err}`)
})

await check('runRemove：软链接只删链接，不跟进去', async () => {
  await mkdir(outside, { recursive: true })
  const victim = join(outside, 'keep.txt')
  await writeFile(victim, 'keep')
  const link = join(workspace, 'link')
  await symlink(outside, link, 'dir')
  const out = JSON.parse(await run({ path: 'link' }))
  assert(out.type === 'symlink', `返回 ${JSON.stringify(out)}`)
  assert(!existsSync(link), '链接应删除')
  assert(existsSync(victim), '链接指向的内容不能被删')
})

await check('runRemove：软链接指到系统目录时删内部文件被拒', async () => {
  const link = join(workspace, 'etclink')
  await symlink('/etc', link, 'dir')
  let err = ''
  try {
    await run({ path: 'etclink/hosts' })
  } catch (e) {
    err = e instanceof Error ? e.message : String(e)
  }
  assert(err.includes('删除被拒绝'), `实际：${err}`)
})

await fsRm(root, { recursive: true, force: true })

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')

async function run(args) {
  if (!runRemove) {
    runRemove = await withMainModules(
      { remove: '/src/main/loop/tool/builtin/lib/remove.ts' },
      ({ remove }) => remove
    )
  }
  return runRemove.runRemove(args, workspace)
}
