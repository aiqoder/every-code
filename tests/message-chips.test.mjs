/**
 * 已发送消息的胶囊解析 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/message-chips.test.mjs
 *
 * 重点盯住「引用头 + 代码块」展开后的展示层：
 * 代码要藏起来，用户写在代码后面的提问要显示出来，
 * 哪怕历史消息把提问粘在了结束围栏那一行。
 */
import {
  splitMessageSegments,
  stripFencedCode
} from '../src/renderer/src/views/chat/messageChips.ts'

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

const sample = [
  'src/renderer/src/views/agents/AgentListView.vue:408-424',
  '```vue',
  '<button>',
  '  配置',
  '</button>',
  '``` 改为配置两个字'
].join('\n')

check('结束围栏后的提问保留下来', () => {
  const text = stripFencedCode(sample)
  if (!text.includes('改为配置两个字')) throw new Error(`提问被吞了: ${text}`)
})

check('代码内容不再出现在气泡文本里', () => {
  const text = stripFencedCode(sample)
  if (text.includes('<button>')) throw new Error(`代码还在: ${text}`)
})

check('引用头仍然保留', () => {
  const text = stripFencedCode(sample)
  if (!text.includes('AgentListView.vue:408-424')) throw new Error(text)
})

check('气泡分成引用胶囊 + 提问文字', () => {
  const segs = splitMessageSegments(stripFencedCode(sample))
  eq(
    segs.map((seg) => seg.kind),
    ['ref', 'text'],
    '分段'
  )
  if (segs[1].text.trim() !== '改为配置两个字') throw new Error(segs[1].text)
})

check('胶囊和文字在同一行，不换行', () => {
  for (const raw of [
    [sample.replace('``` 改为配置两个字', '```'), '', '改为配置两个字'].join('\n'),
    sample
  ]) {
    const segs = splitMessageSegments(stripFencedCode(raw))
    eq(
      segs.map((seg) => seg.kind),
      ['ref', 'text'],
      '分段'
    )
    const tail = segs[1].text
    if (tail.includes('\n')) throw new Error(`气泡里换行了: ${JSON.stringify(tail)}`)
    if (!/^\s改为配置两个字$/.test(tail)) throw new Error(`文字不对: ${JSON.stringify(tail)}`)
  }
})

check('正常空行分隔的提问不受影响', () => {
  const text = stripFencedCode(`${sample.replace('``` 改为配置两个字', '```')}\n\n改为配置两个字`)
  const segs = splitMessageSegments(text)
  eq(
    segs.map((seg) => seg.kind),
    ['ref', 'text'],
    '分段'
  )
  if (segs[1].text.trim() !== '改为配置两个字') throw new Error(segs[1].text)
})

check('多段引用都能识别', () => {
  const two = [
    'src/a.ts:1-2',
    '```ts',
    'const a = 1',
    '```',
    '再看 src/b.ts:5-6',
    '```ts',
    'const b = 2',
    '``` 顺手改掉'
  ].join('\n')
  const segs = splitMessageSegments(stripFencedCode(two))
  eq(
    segs.filter((seg) => seg.kind === 'ref').map((seg) => seg.token),
    ['src/a.ts:1-2', 'src/b.ts:5-6'],
    '引用'
  )
  if (!stripFencedCode(two).includes('顺手改掉')) throw new Error('尾部提问丢了')
})

check('代码块里的路径样式不当胶囊', () => {
  const text = stripFencedCode(['看看这段', '```ts', '// src/a.ts:1-2', '```'].join('\n'))
  const segs = splitMessageSegments(text)
  eq(
    segs.map((seg) => seg.kind),
    ['text'],
    '分段'
  )
})

check('用户自己敲的围栏代码原样留在气泡里', () => {
  const raw = ['这段代码报错了', '```js', 'const a = 1', '```'].join('\n')
  eq(stripFencedCode(raw), raw, '整段文本')
  const segs = splitMessageSegments(stripFencedCode(raw))
  eq(
    segs.map((seg) => seg.kind),
    ['text'],
    '分段'
  )
})

check('整条消息只有代码块时气泡不为空', () => {
  const raw = ['```', 'hello', '```'].join('\n')
  eq(stripFencedCode(raw), raw, '整段文本')
})

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
