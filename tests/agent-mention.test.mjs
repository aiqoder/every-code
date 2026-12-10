/**
 * @ 召唤的纯逻辑回归：token 识别、过滤、展开成标记、从历史还原。
 *
 * 运行：node --experimental-strip-types tests/agent-mention.test.mjs
 */
import {
  applyMentionPick,
  expandMentions,
  filterMentionAgents,
  findMentionToken,
  parseMentions,
  stripMentionMarkup
} from '../src/renderer/src/views/chat/agentMention.ts'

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

const agents = [
  { agentId: 'pkg_reviewer', name: '代码审查员', description: '只看代码质量' },
  { agentId: 'pkg_writer', name: '文案', description: '写文案、改稿' },
  { agentId: 'pkg_self', name: '主智能体', description: '当前会话自己' }
]

check('顶格和空白后的 @ 都能识别', () => {
  eq(findMentionToken('@代码', 3), { start: 0, query: '代码' }, '顶格')
  eq(findMentionToken('帮我 @代', 5), { start: 3, query: '代' }, '空白后')
})

check('邮件地址里的 @ 不触发菜单', () => {
  if (findMentionToken('mail@example', 12)) throw new Error('不该识别邮件地址')
  if (findMentionToken('a@b c', 4)) throw new Error('@ 前后非空白时不该识别')
})

check('@ 后面含空白就不再是 token', () => {
  if (findMentionToken('@代码 审查', 6)) throw new Error('应该已经结束')
})

check('过滤按名称/描述命中，并排除主智能体', () => {
  const hits = filterMentionAgents(agents, '审查', 'pkg_self')
  eq(
    hits.map((item) => item.agentId),
    ['pkg_reviewer'],
    '名称命中'
  )
  const byDesc = filterMentionAgents(agents, '改稿', 'pkg_self')
  eq(
    byDesc.map((item) => item.agentId),
    ['pkg_writer'],
    '描述命中'
  )
  const all = filterMentionAgents(agents, '', 'pkg_self')
  eq(
    all.map((item) => item.agentId),
    ['pkg_reviewer', 'pkg_writer'],
    '空查询列出全部候选'
  )
})

check('选中后替换成 @名称 + 空格，光标落位正确', () => {
  const result = applyMentionPick('请 @代', { start: 2, query: '代' }, '代码审查员')
  eq(result.text, '请 @代码审查员 ', '替换结果')
  eq(result.caret, 9, '光标位置')
})

check('发送前把 @ 展开成 agent-mention 标记', () => {
  const { content, mentions } = expandMentions('@代码审查员 帮我看看这次改动', agents)
  if (!content.includes('<agent-mention id="pkg_reviewer" name="代码审查员" />')) {
    throw new Error(`标记缺失: ${content}`)
  }
  if (!content.startsWith('@代码审查员')) throw new Error('原话要保留')
  eq(
    mentions.map((item) => item.agentId),
    ['pkg_reviewer'],
    '命中的智能体'
  )
})

check('没 @ 时正文一字不改', () => {
  const { content, mentions } = expandMentions('普通一句话', agents)
  eq(content, '普通一句话', '正文')
  eq(mentions, [], '无提及')
})

check('长名字优先匹配，避免前缀吃掉完整名字', () => {
  const list = [
    { agentId: 'pkg_a', name: '审查' },
    { agentId: 'pkg_b', name: '审查员' }
  ]
  const { mentions } = expandMentions('@审查员 看一下', list)
  eq(
    mentions.map((item) => item.agentId),
    ['pkg_b'],
    '应命中更长的名字'
  )
})

check('同一个智能体 @ 两次只展开一条', () => {
  const { content } = expandMentions('@代码审查员 先看 a\n@代码审查员 再看 b', agents)
  eq((content.match(/<agent-mention/g) || []).length, 1, '标记条数')
})

check('气泡展示时把标记去掉、原话保留', () => {
  const raw = '@代码审查员 帮我看看\n\n<agent-mention id="pkg_reviewer" name="代码审查员" />'
  eq(stripMentionMarkup(raw), '@代码审查员 帮我看看', '去掉标记')
})

check('从历史消息还原被 @ 的智能体', () => {
  const raw =
    '看一下\n\n<agent-mention id="pkg_reviewer" name="代码审查员" />\n<agent-mention id="pkg_writer" name="文案" />'
  eq(
    parseMentions(raw).map((item) => item.agentId),
    ['pkg_reviewer', 'pkg_writer'],
    '两个提及'
  )
  eq(parseMentions('没有标记'), [], '无标记')
})

if (failed) {
  console.log(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
