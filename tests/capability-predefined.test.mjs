/**
 * 内置工具（predefinedTools）勾选结果的落盘与读取。
 *
 * 运行：node --experimental-strip-types tests/capability-predefined.test.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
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

check('勾选结果写进 capabilities.json', () => {
  bindings.saveBindings(
    'demo',
    { tools: [], skills: [], connectors: [], predefinedTools: ['read', 'write'] },
    '1.0.0'
  )
  const raw = JSON.parse(readFileSync(fileOf('demo'), 'utf8'))
  const list = JSON.stringify(raw.predefinedTools)
  if (list !== '["read","write"]') throw new Error(`实际 ${list}`)
})

check('读回状态里带着勾选结果', () => {
  const state = bindings.agentCapabilityState('demo')
  const list = JSON.stringify(state.predefinedTools)
  if (list !== '["read","write"]') throw new Error(`实际 ${list}`)
})

check('全部取消也保留为空数组', () => {
  bindings.saveBindings('demo', { tools: [], skills: [], connectors: [], predefinedTools: [] })
  const raw = JSON.parse(readFileSync(fileOf('demo'), 'utf8'))
  if (!Array.isArray(raw.predefinedTools) || raw.predefinedTools.length !== 0) {
    throw new Error(`实际 ${JSON.stringify(raw.predefinedTools)}`)
  }
})

check('老清单没有该字段时读成 undefined', () => {
  const dir = join(home, 'agents', 'legacy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    fileOf('legacy'),
    JSON.stringify({
      version: 1,
      agent: { id: 'legacy', version: '1.0.0' },
      bound: { tools: [], skills: [], connectors: [] },
      updatedAt: ''
    })
  )
  const state = bindings.agentCapabilityState('legacy')
  if (state.predefinedTools !== undefined) throw new Error('老清单不该有默认值')
})

rmSync(home, { recursive: true, force: true })

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
