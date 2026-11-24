/**
 * 智能体头像对齐 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/agent-avatar.test.mjs
 *
 * 盯一件事：聊天框与能力中心对同一个智能体必须拿到同一张头像。
 * 服务端 `agent.avatar` 常为空（包同步不上传 data URI），
 * 只能靠 package.remoteId ↔ agent.id 把本机包头像接回来。
 */
import { withPackageAvatars } from '../src/renderer/src/lib/agentAvatar.ts'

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

const agent = (id, agentId, avatar = '') => ({
  id,
  agentId,
  name: agentId,
  description: '',
  avatar
})
const pkg = (remoteId, avatar) => ({ remoteId, avatar })

check('服务端头像为空时用本机包头像补齐', () => {
  const agents = [agent(7, 'writer'), agent(8, 'coder')]
  const packages = [pkg(7, 'data:image/png;base64,AAA'), pkg(8, 'data:image/png;base64,BBB')]
  const merged = withPackageAvatars(agents, packages)
  eq(merged[0].avatar, 'data:image/png;base64,AAA', '第 1 个智能体')
  eq(merged[1].avatar, 'data:image/png;base64,BBB', '第 2 个智能体')
})

check('服务端头像与包头像不同时以包为准', () => {
  const merged = withPackageAvatars(
    [agent(7, 'writer', 'https://cdn.example.com/old.png')],
    [pkg(7, 'data:image/png;base64,LOCAL')]
  )
  eq(merged[0].avatar, 'data:image/png;base64,LOCAL', '以能力中心显示的头像为准')
})

check('没有包或未绑定 remoteId 的智能体保持原样', () => {
  const agents = [agent(9, 'plain', 'https://cdn.example.com/a.png'), agent(10, 'empty')]
  const merged = withPackageAvatars(agents, [pkg(null, 'data:image/png;base64,NONE')])
  eq(merged[0].avatar, 'https://cdn.example.com/a.png', '无绑定时保留服务端头像')
  eq(merged[1].avatar, '', '无包头像时保持空串')
})

check('包头像为空不覆盖服务端头像', () => {
  const merged = withPackageAvatars(
    [agent(7, 'writer', 'https://cdn.example.com/a.png')],
    [pkg(7, '')]
  )
  eq(merged[0].avatar, 'https://cdn.example.com/a.png', '空头像不参与覆盖')
})

check('没有匹配时返回原数组，不制造多余副本', () => {
  const agents = [agent(1, 'a')]
  const merged = withPackageAvatars(agents, [pkg(2, 'data:image/png;base64,X')])
  eq(merged === agents, true, '保持引用')
})

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
