/**
 * 插件包同步契约回归。
 *
 * 运行：node --experimental-strip-types tests/package-sync.test.mjs
 *
 * 重点盯三件事：
 * 1. 包清单不再解析内置工具名单（老包里的 predefinedTools 直接忽略）；
 * 2. 控制台同款请求体只登记包自带工具与技能，不携带任何内置工具名单，也不再有
 *    packageId/packageVersion 这类服务端已删除的 cpk 概念；
 * 3. 包自带工具参数按服务端 ParamInput 字段名映射，不再发旧的内联协议。
 *
 * manifest 在主进程侧、含无后缀相对导入，用 tests/support/load-main.mjs 的 Vite 管线加载。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  agentSyncInput,
  packageSkillNames,
  packageToolNames,
  skillSyncInputs,
  toolSyncInputs
} from '../src/shared/packageSync.ts'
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

check('智能体同步体不携带内置工具名单', () => {
  const body = agentSyncInput(basePackage(), 'client-a')
  assert(!('predefinedTools' in body), '同步体不能出现内置工具名单')
})

check('智能体同步体不携带 maxSteps', () => {
  const body = agentSyncInput(basePackage({ maxSteps: 20 }))
  assert(!('maxSteps' in body), '步数由 agent loop 默认值决定，同步体不能再带 maxSteps')
})

check('智能体同步体不带 cpk 概念（packageId/packageVersion）', () => {
  const body = agentSyncInput(basePackage(), 'client-a')
  assert(!('packageId' in body) && !('packageVersion' in body), '服务端已无包概念，字段不得出现')
})

check('包上残留的老字段不会漏进同步体', () => {
  const body = agentSyncInput(basePackage({ predefinedTools: ['read', 'edit'] }))
  assert(!('predefinedTools' in body), '即使输入里带着老字段，同步体也不能发出去')
})

check('包身份即智能体 ID，归属本机客户端', () => {
  const body = agentSyncInput(basePackage(), 'client-a')
  assert(body.agentId === 'demo-pkg', 'agentId 必须原样带上')
  assert(body.clientId === 'client-a', 'clientId 必须是本机客户端')
})

check('包自带工具映射成服务端 LibraryToolInput', () => {
  const tools = toolSyncInputs(basePackage(), 'client-a')
  assert(tools.length === 1, '包自带工具都应上报')
  const tool = tools[0]
  assert(tool.protocol === 'websocket', `协议实际 ${tool.protocol}`)
  assert(tool.clientId === 'client-a', '工具归属本机客户端')
  assert(!('version' in tool), '服务端工具库已无版本字段')
  const param = tool.parameters[0]
  assert(param.paramType === 'string', `paramType 实际 ${param.paramType}`)
  assert(param.isRequired === true, 'isRequired 应映射 required')
  assert(!('type' in param), '不能残留旧的 type 字段')
})

check('工具定义版本不再上报（服务端无该字段）', () => {
  const tools = toolSyncInputs(
    basePackage({
      tools: [{ name: 'demo_lookup', description: '查数据', version: '2.0.0', parameters: [] }]
    })
  )
  assert(!('version' in tools[0]), 'version 属于包清单，不进服务端工具库')
})

check('缺目录的技能被剔除，同目录技能去重', () => {
  const skills = skillSyncInputs(
    basePackage({
      skills: [
        { name: '演示技能', description: '', folder: '/tmp/pkg/skills/demo' },
        { name: '重复技能', description: '', folder: '/tmp/pkg/skills/demo' },
        { name: '无目录', description: '', folder: '  ' }
      ]
    })
  )
  assert(skills.length === 1, `实际 ${skills.length} 条`)
  assert(skills[0].name === '演示技能', '同目录重复登记只保留第一条')
  assert(skills[0].protocol === 'websocket', '协议固定 websocket')
})

check('卸载清单按包声明定位工具与技能', () => {
  const pkg = basePackage()
  assert(packageToolNames(pkg).join(',') === 'demo_lookup', '工具名清单')
  assert(packageSkillNames(pkg).join(',') === '演示技能', '技能名清单（已去目录重）')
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
