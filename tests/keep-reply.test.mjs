/**
 * 对话收尾时历史快照缺正文的回归。
 *
 * 运行：node --experimental-strip-types tests/keep-reply.test.mjs
 *
 * 模拟：SDK 一轮结束后整表刷新历史，而服务端还没落库最后一条助手消息。
 */
import {
  keepStreamedReply,
  lacksLastReply,
  mergeTimeline
} from '../src/renderer/src/views/chat/keepReply.ts'

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

const user = (id, text) => ({ kind: 'user', id, text })
const say = (id, text, reasoning = '') => ({ kind: 'assistant', id, text, reasoning })

function scenario(name, run) {
  console.log(`\n# ${name}`)
  run()
}

scenario('历史缺最后一条正文', () => {
  const previous = [user('u1', '写一段说明'), say('a1', '这是流式输出的正文。')]
  const next = [user('m-1', '写一段说明')]
  const out = keepStreamedReply(previous, next)
  check('缺正文时补回', out.length === 2 && out[1].kind === 'assistant')
  check('补回的是同一段正文', out[1]?.text === '这是流式输出的正文。', out[1]?.text)
  check('用户消息不重复', out.filter((i) => i.kind === 'user').length === 1)
})

scenario('历史已带正文', () => {
  const previous = [user('u1', '问题'), say('a1', '旧正文')]
  const next = [user('m-1', '问题'), say('m-2', '新正文')]
  check('有正文时不动时间轴', keepStreamedReply(previous, next) === next)
})

scenario('新一轮提问', () => {
  const previous = [user('u1', '第一问'), say('a1', '第一答')]
  const next = [user('m-1', '第一问'), say('m-2', '第一答'), user('m-3', '第二问')]
  check('新一轮不补上一轮正文', keepStreamedReply(previous, next) === next)
})

scenario('上一轮只有工具', () => {
  const previous = [user('u1', '执行命令'), { kind: 'tool', id: 't1' }]
  const next = [user('m-1', '执行命令')]
  check('无正文可补时保持原样', keepStreamedReply(previous, next) === next)
})

scenario('本地 id 与服务端不一致', () => {
  const previous = [user('local-1', '同样的提问'), say('a1', '回答')]
  const next = [user('m-9', '同样的提问')]
  const out = keepStreamedReply(previous, next)
  check('按内容也能对齐', out.length === 2 && out[1]?.text === '回答')
})

scenario('补回的 id 撞车', () => {
  const previous = [user('u1', '问题'), say('a1', '正文')]
  const next = [user('m-1', '问题'), say('a1', '')]
  const out = keepStreamedReply(previous, next)
  const ids = out.map((i) => i.id)
  check('空正文不算已回复', out.length === 3)
  check('撞车的 id 已改写', new Set(ids).size === ids.length, ids.join(','))
})

scenario('助手消息是空白', () => {
  const previous = [user('u1', '问题'), say('a1', '正文在这里')]
  const next = [user('m-1', '问题'), say('m-2', '   ')]
  check('空白助手消息触发补齐', keepStreamedReply(previous, next).length === 3)
})

scenario('多轮历史只补最后一轮', () => {
  const previous = [user('u1', '一'), say('a1', '答一'), user('u2', '二'), say('a2', '答二')]
  const next = [user('m-1', '一'), say('m-2', '答一'), user('m-3', '二')]
  const out = keepStreamedReply(previous, next)
  check(
    '只补最后一轮',
    out.length === 4 && out[3]?.text === '答二',
    JSON.stringify(out.map((i) => i.text))
  )
})

scenario('识别缺正文的快照', () => {
  check('缺正文的快照能被识别', lacksLastReply([user('m-1', '问题')]) === true)
  check('有正文的快照不被误判', lacksLastReply([user('m-1', '问题'), say('m-2', '答')]) === false)
  check('没有用户消息不算缺', lacksLastReply([say('a1', '孤立回复')]) === false)
})

scenario('历史完整', () => {
  const previous = [user('u1', '问题'), say('a1', '回答')]
  const next = [user('m-1', '问题'), say('m-2', '回答')]
  check('历史完整时原样采用', mergeTimeline(previous, next, true) === next)
})

scenario('历史连本轮用户消息都没落库', () => {
  const previous = [
    user('m-1', '上一问'),
    say('m-2', '上一答'),
    user('local-2', '这一问'),
    say('a-2', '这一答')
  ]
  const stale = [user('m-1', '上一问'), say('m-2', '上一答')]
  check('保护窗内保留屏幕上的内容', mergeTimeline(previous, stale, true) === previous)
  check('保护窗外以服务端为准', mergeTimeline(previous, stale, false) === stale)
})

scenario('收尾时收到空历史', () => {
  const previous = [user('local-1', '这一问'), say('a-1', '这一答')]
  check('保护窗内不清屏', mergeTimeline(previous, [], true) === previous)
  check('保护窗外按服务端清空', mergeTimeline(previous, [], false).length === 0)
})

scenario('同一句话重复发送', () => {
  const previous = [
    user('m-1', '再来一次'),
    say('m-2', '第一次的回答'),
    user('local-3', '再来一次'),
    say('a-3', '第二次的回答')
  ]
  const next = [user('m-1', '再来一次'), say('m-2', '第一次的回答'), user('m-8', '再来一次')]
  const out = mergeTimeline(previous, next, true)
  const last = out[out.length - 1]
  check('按最近一轮补正文', last?.kind === 'assistant' && last.text === '第二次的回答', last?.text)
})

scenario('新历史的最后一轮在旧时间轴里找不到', () => {
  const previous = [user('m-1', '旧问题'), say('m-2', '旧回答')]
  const next = [user('m-7', '新问题')]
  check('不把旧回复串到新问题', mergeTimeline(previous, next, true) === next)
})

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
process.exit(failed ? 1 : 0)
