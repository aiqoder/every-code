/**
 * 插件包同步契约回归。
 *
 * 运行：node --experimental-strip-types tests/package-sync.test.mjs
 *
 * 重点盯三件事：
 * 1. 包清单不再解析内置工具名单（老包里的 predefinedTools 直接忽略）；
 * 2. 同步体只登记包自带工具与技能，不携带任何内置工具名单；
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
        version: '1.0.0',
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

  check('老包里的 predefinedTools 被忽略，不再解析', () => {
    const m = parseManifest(
      'id: demo-pkg\nname: 演示\nversion: 1.0.0\npredefinedTools:\n  - read\n  - edit\n'
    )
    assert(!('predefinedTools' in m), '清单不应再带内置工具名单')
  })

  check('predefinedTools 写了非法值也不影响安装', () => {
    const m = parseManifest(
      'id: demo-pkg\nname: 演示\nversion: 1.0.0\npredefinedTools:\n  - ../etc\n'
    )
    assert(m.id === 'demo-pkg', '老字段应整体忽略，不参与校验')
  })

  check('老包里的 maxSteps 被忽略，不再解析', () => {
    const m = parseManifest('id: demo-pkg\nname: 演示\nversion: 1.0.0\nmaxSteps: 9999\n')
    assert(!('maxSteps' in m), '清单不再声明步数，老字段应忽略')
  })
})

check('同步体不携带内置工具名单', () => {
  const body = packageSyncBody(basePackage())
  assert(!('predefinedTools' in body), '同步体不能出现内置工具名单')
})

check('同步体不携带 maxSteps', () => {
  const body = packageSyncBody(basePackage({ maxSteps: 20 }))
  assert(!('maxSteps' in body), '步数由 agent loop 默认值决定，同步体不能再带 maxSteps')
})

check('包上残留的老字段不会漏进同步体', () => {
  const body = packageSyncBody(basePackage({ predefinedTools: ['read', 'edit'] }))
  assert(!('predefinedTools' in body), '即使输入里带着老字段，同步体也不能发出去')
})

check('同步体带上工具定义版本', () => {
  const body = packageSyncBody(
    basePackage({
      tools: [{ name: 'demo_lookup', description: '查数据', version: '2.0.0', parameters: [] }]
    })
  )
  assert(body.tools[0].version === '2.0.0', `实际 ${body.tools[0].version}`)
})

check('工具没写版本时按 1.0.0 上报', () => {
  const body = packageSyncBody(
    basePackage({ tools: [{ name: 'demo_lookup', description: '查数据', parameters: [] }] })
  )
  assert(body.tools[0].version === '1.0.0', `实际 ${body.tools[0].version}`)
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

// 安装记录只保存安装事实；内置工具名单不再出现在任何本地记录里。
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

    check('安装记录里没有内置工具名单字段', () => {
      const found = store.findRecord('demo-pkg')
      assert(found.predefinedTools === undefined, '内置工具名单不应落盘')
    })

    check('保存 remoteId 不影响其他字段', () => {
      store.setRecordRemoteId('demo-pkg', 42)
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
