/**
 * 插件包同步契约回归。
 *
 * 运行：node --experimental-strip-types tests/package-sync.test.mjs
 *
 * 重点盯三件事：
 * 1. predefinedTools 的「省略」与「显式空数组」语义不同，不能互相替代；
 * 2. manifest 的 predefinedTools 校验（重复、非法名）；
 * 3. 包自带工具参数按服务端 ParamInput 字段名映射，不再发旧的内联协议。
 *
 * manifest 在主进程侧、含无后缀相对导入，用 tests/support/load-main.mjs 的 Vite 管线加载。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packageSyncBody } from '../src/shared/packageSync.ts'
import { withMainModules } from './support/load-main.mjs'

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

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

function basePackage(overrides = {}) {
  return {
    id: 'demo-pkg',
    name: '演示插件',
    description: '描述',
    version: '1.0.0',
    author: 'me',
    avatar: '',
    systemPrompt: '你是演示助手',
    maxSteps: 20,
    remoteId: null,
    skills: [{ name: '演示技能', description: '技能说明', folder: '/tmp/pkg/skills/demo' }],
    tools: [
      {
        name: 'demo_lookup',
        description: '查演示数据',
        parameters: [{ name: 'key', type: 'string', description: '键', required: true }]
      }
    ],
    hasUi: false,
    configured: false,
    installDir: '/tmp/pkg',
    ...overrides
  }
}

await withMainModules({ manifest: '/src/main/loop/package/manifest.ts' }, ({ manifest }) => {
  const parseManifest = manifest.parseManifest

  check('manifest 未声明 predefinedTools 时保持 undefined', () => {
    const m = parseManifest('id: demo-pkg\nname: 演示\nversion: 1.0.0\n')
    assert(m.predefinedTools === undefined, '应为 undefined，交服务端用默认名单')
  })

  check('manifest 显式空数组表示一个都不装', () => {
    const m = parseManifest('id: demo-pkg\nname: 演示\nversion: 1.0.0\npredefinedTools: []\n')
    assert(Array.isArray(m.predefinedTools) && m.predefinedTools.length === 0, '应为空数组')
  })

  check('manifest 解析选装名单', () => {
    const m = parseManifest(
      'id: demo-pkg\nname: 演示\nversion: 1.0.0\npredefinedTools:\n  - read\n  - edit\n'
    )
    assert(m.predefinedTools.join(',') === 'read,edit', `实际 ${m.predefinedTools}`)
  })

  check('manifest 拒绝重复的选装名（大小写无关）', () => {
    let threw = false
    try {
      parseManifest(
        'id: demo-pkg\nname: 演示\nversion: 1.0.0\npredefinedTools:\n  - read\n  - READ\n'
      )
    } catch {
      threw = true
    }
    assert(threw, '重复名应报错')
  })

  check('manifest 拒绝非法选装名', () => {
    let threw = false
    try {
      parseManifest('id: demo-pkg\nname: 演示\nversion: 1.0.0\npredefinedTools:\n  - ../etc\n')
    } catch {
      threw = true
    }
    assert(threw, '非法名应报错')
  })
})

check('同步体省略 predefinedTools 时不带该字段', () => {
  const body = packageSyncBody(basePackage())
  assert(!('predefinedTools' in body), '省略时不能出现该字段，否则服务端默认名单失效')
})

check('同步体保留显式空的选装名单', () => {
  const body = packageSyncBody(basePackage({ predefinedTools: [] }))
  assert(Array.isArray(body.predefinedTools) && body.predefinedTools.length === 0, '应保留空数组')
})

check('同步体带上选装名单', () => {
  const body = packageSyncBody(basePackage({ predefinedTools: ['read', 'edit'] }))
  assert(body.predefinedTools.join(',') === 'read,edit', `实际 ${body.predefinedTools}`)
})

check('包自带工具参数映射成服务端 ParamInput 字段名', () => {
  const body = packageSyncBody(basePackage())
  const param = body.tools[0].parameters[0]
  assert(param.paramType === 'string', `paramType 实际 ${param.paramType}`)
  assert(param.isRequired === true, 'isRequired 应映射 required')
  assert(Array.isArray(param.children), 'children 必须是数组')
  assert(!('type' in param), '不能残留旧的 type 字段')
})

check('同步体按 packageId 定位，不再依赖 slug 猜归属', () => {
  const body = packageSyncBody(basePackage())
  assert(body.packageId === 'demo-pkg', 'packageId 必须原样带上')
  assert(body.packageVersion === '1.0.0', 'packageVersion 必须原样带上')
})

check('缺目录的技能被剔除，避免服务端校验失败', () => {
  const body = packageSyncBody(
    basePackage({ skills: [{ name: '无目录', description: '', folder: '  ' }] })
  )
  assert(body.skills.length === 0, '空目录技能应被过滤')
})

// 选装结果存在本机安装记录里，覆盖 manifest。用临时目录，不碰真实 ~/.every-buddy。
const tmpRoot = await mkdtemp(join(tmpdir(), 'everycode-pkg-sync-'))
const savedHome = process.env.EVERYCODE_HOME
process.env.EVERYCODE_HOME = join(tmpRoot, 'data')
try {
  await withMainModules({ store: '/src/main/loop/package/store.ts' }, ({ store }) => {
    const record = {
      id: 'demo-pkg',
      version: '1.0.0',
      remoteId: null,
      installedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
    store.upsertRecord(record)

    check('未勾选过时记录里没有 predefinedTools', () => {
      const found = store.findRecord('demo-pkg')
      assert(found.predefinedTools === undefined, '应为 undefined，沿用 manifest')
    })

    check('勾选结果落盘并去重（大小写无关）', () => {
      store.setRecordPredefinedTools('demo-pkg', ['read', 'edit', 'READ', '  '])
      const found = store.findRecord('demo-pkg')
      assert(found.predefinedTools.join(',') === 'read,edit', `实际 ${found.predefinedTools}`)
    })

    check('显式清空要存成空数组，不能退回 undefined', () => {
      store.setRecordPredefinedTools('demo-pkg', [])
      const found = store.findRecord('demo-pkg')
      assert(
        Array.isArray(found.predefinedTools) && found.predefinedTools.length === 0,
        '空数组必须保留，它表示一个都不装'
      )
    })

    check('传 undefined 恢复默认，字段被移除', () => {
      store.setRecordPredefinedTools('demo-pkg', undefined)
      const found = store.findRecord('demo-pkg')
      assert(found.predefinedTools === undefined, '恢复默认后不应残留该字段')
    })

    check('保存选装不影响 remoteId 等其他字段', () => {
      store.setRecordRemoteId('demo-pkg', 42)
      store.setRecordPredefinedTools('demo-pkg', ['read'])
      const found = store.findRecord('demo-pkg')
      assert(found.remoteId === 42, `remoteId 实际 ${found.remoteId}`)
      assert(found.version === '1.0.0', 'version 不应被改写')
    })
  })
} finally {
  if (savedHome === undefined) delete process.env.EVERYCODE_HOME
  else process.env.EVERYCODE_HOME = savedHome
  await rm(tmpRoot, { recursive: true, force: true })
}

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
