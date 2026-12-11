/**
 * 智能体「本机可用」判定的纯逻辑回归：按技能目录是否存在过滤别台电脑的条目。
 *
 * 运行：node --experimental-strip-types tests/agent-usability.test.mjs
 */
import { agentRunnableHere, agentSkillFolders } from '../src/renderer/src/lib/agentUsability.ts'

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

function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${label}: 期望 ${b}，实际 ${a}`)
}

/** 构造一个「本机有这些目录」的存在性函数。 */
function existsAmong(...folders) {
  const set = new Set(folders)
  return (path) => set.has(path)
}

check('没有技能的智能体视为可用', () => {
  eq(
    agentRunnableHere({}, () => false),
    true,
    '空智能体'
  )
  eq(
    agentRunnableHere({ skills: [] }, () => false),
    true,
    '空技能列表'
  )
})

check('服务端/HTTP 技能不依赖本机目录', () => {
  const agent = {
    skills: [
      { name: 'a', protocol: 'server', folder: '' },
      { name: 'b', protocol: 'http', folder: '/nope' }
    ]
  }
  eq(agentSkillFolders(agent), [], '不应检查本机目录')
  eq(
    agentRunnableHere(agent, () => false),
    true,
    '任何时候可用'
  )
})

check('websocket 技能的目录在本机存在才可用', () => {
  const mine = {
    skills: [
      { name: 'a', protocol: 'websocket', folder: '/Users/me/.every-buddy/packages/a' },
      { name: 'b', protocol: 'websocket', folder: '/Users/me/.every-buddy/packages/b' }
    ]
  }
  eq(
    agentRunnableHere(
      mine,
      existsAmong('/Users/me/.every-buddy/packages/a', '/Users/me/.every-buddy/packages/b')
    ),
    true,
    '都在'
  )

  const foreign = {
    skills: [
      { name: 'w', protocol: 'websocket', folder: 'C:/Users/Administrator/.every-buddy/packages/x' }
    ]
  }
  eq(
    agentRunnableHere(foreign, existsAmong('/Users/me/.every-buddy/packages/a')),
    false,
    '别台电脑的目录'
  )
})

check('websocket 技能缺 folder 视为按名查找，不拦截', () => {
  const agent = { skills: [{ name: 'a', protocol: 'websocket', folder: '' }] }
  eq(agentSkillFolders(agent), [], '不产生目录')
  eq(
    agentRunnableHere(agent, () => false),
    true,
    '可用'
  )
})

check('重复目录只检查一次，返回值去重', () => {
  const agent = {
    skills: [
      { name: 'a', protocol: 'websocket', folder: '/p' },
      { name: 'b', protocol: 'websocket', folder: '/p' }
    ]
  }
  eq(agentSkillFolders(agent), ['/p'], '去重')
  let calls = 0
  agentRunnableHere(agent, () => {
    calls += 1
    return true
  })
  // 判定函数按去重后的目录回调；调用次数与目录数一致（此处 1）。
  eq(calls, 1, '回调次数')
})

if (failed > 0) {
  console.log(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
