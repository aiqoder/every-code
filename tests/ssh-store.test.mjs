/**
 * ssh/store.ts 纯逻辑：按 id / 名称解析 profile（重名报错）、TOFU 指纹回写。
 *
 * 运行：node --experimental-strip-types tests/ssh-store.test.mjs
 * 用 withMainModules 的 Electron 替身（safeStorage 声明不可用，走明文降级）。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

let failed = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

const userData = await mkdtemp(join(tmpdir(), 'ec-ssh-store-'))
process.env.EVERYCODE_TEST_USERDATA = userData
process.env.EVERYCODE_HOME = userData

await withMainModules({ store: '/src/main/ssh/store.ts' }, async ({ store }) => {
  store.saveStore({
    version: 1,
    profiles: [
      { id: 'id-a', name: 'prod', host: '1.1.1.1', port: 22, username: 'root', authType: 'password', hasSecret: false, createdAt: 1 },
      { id: 'id-b', name: 'staging', host: '2.2.2.2', port: 22, username: 'deploy', authType: 'password', hasSecret: false, createdAt: 2 }
    ]
  })

  await check('按 id 精确解析', () => {
    assert(store.findProfileByRef('id-b')?.name === 'staging', 'id-b 应解析到 staging')
  })

  await check('按名称解析', () => {
    assert(store.findProfileByRef('prod')?.id === 'id-a', 'prod 应解析到 id-a')
  })

  await check('名称大小写不敏感', () => {
    assert(store.findProfileByRef('PROD')?.id === 'id-a', 'PROD 应解析到 id-a')
  })

  await check('找不到返回 null', () => {
    assert(store.findProfileByRef('nope') === null, '未知名称应返回 null')
  })

  await check('TOFU 回写指纹与最近连接时间', () => {
    store.touchProfile('id-a', { fingerprint: 'SHA256:abc', connectedAt: 1000 })
    const p = store.findProfile('id-a')
    assert(p.hostFingerprint === 'SHA256:abc', '指纹应写入')
    assert(p.lastConnectedAt === 1000, '最近连接时间应写入')
  })

  await check('重名时按名称解析报错并列出 id', () => {
    const current = store.loadStore()
    current.profiles.push({ id: 'id-c', name: 'prod', host: '3.3.3.3', port: 22, username: 'x', authType: 'password', hasSecret: false, createdAt: 3 })
    store.saveStore(current)
    let threw = ''
    try {
      store.findProfileByRef('prod')
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err)
    }
    assert(/多个/.test(threw), `重名应报错：${threw}`)
    assert(threw.includes('id-a') && threw.includes('id-c'), `应列出冲突 id：${threw}`)
    // 用 id 仍可精确命中
    assert(store.findProfileByRef('id-c')?.id === 'id-c', 'id 精确匹配不受重名影响')
  })
})

await rm(userData, { recursive: true, force: true })
if (failed > 0) {
  console.log(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\nALL PASS')
