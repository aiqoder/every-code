/**
 * 内置工具不再按智能体记录。
 *
 * 运行：node --experimental-strip-types tests/capability-predefined.test.mjs
 *
 * 规则：内置工具对应后台「全局工具库」，所有智能体固定全量可用；
 * 智能体目录里的 capabilities.json 不写、不读这份名单，老清单里的残留字段直接忽略。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const home = mkdtempSync(join(tmpdir(), 'ec-predefined-'))
process.env.EVERYCODE_HOME = home
process.env.EVERYCODE_CHANNEL = 'dev'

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

function fileOf(id) {
  return join(home, 'agents', id, 'capabilities.json')
}

const { bindings } = await withMainModules(
  { bindings: '/src/main/loop/capability/bindings.ts' },
  (mods) => mods
)

check('保存绑定不再写入内置工具名单', () => {
  // 模拟老调用方仍带着该字段：也不能落盘。
  bindings.saveBindings('demo', {
    tools: [],
    skills: [],
    connectors: [],
    predefinedTools: ['read', 'write']
  })
  const raw = JSON.parse(readFileSync(fileOf('demo'), 'utf8'))
  if ('predefinedTools' in raw) throw new Error('capabilities.json 不应再写内置工具名单')
})

check('状态里不返回内置工具名单', () => {
  const state = bindings.agentCapabilityState('demo')
  if ('predefinedTools' in state) throw new Error('状态不应再带内置工具名单')
})

check('老清单里的残留字段被忽略', () => {
  const dir = join(home, 'agents', 'legacy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    fileOf('legacy'),
    JSON.stringify({
      version: 1,
      agent: { id: 'legacy', version: '1.0.0' },
      bound: { tools: [], skills: [], connectors: [] },
      predefinedTools: ['read'],
      updatedAt: ''
    })
  )
  const state = bindings.agentCapabilityState('legacy')
  if ('predefinedTools' in state) throw new Error('老字段应被忽略')
})

rmSync(home, { recursive: true, force: true })

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
