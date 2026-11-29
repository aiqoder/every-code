/**
 * 消息里的「胶囊 token」：代码引用（`路径:起始-结束`）和技能（`/技能名`）。
 *
 * 输入框（CodeMirror 装饰）和已发送消息（普通渲染）都用这里的同一套正则，
 * 保证「发出去之前」和「发出去之后」认出来的东西完全一致。
 */
import type { EditorLineRef } from '@shared/editor'

/**
 * 路径只认 ASCII 文件名字符，避免把紧邻的中文一起吞进引用。
 * 前缀捕获一个「非路径字符」，所以 `这段代码src/index.vue:10-20` 也能识别。
 */
export const REF_RE = new RegExp(
  String.raw`(^|[^-A-Za-z0-9_@.~/])(?=[-A-Za-z0-9_@.~/]*[./])([A-Za-z0-9_@.~-]+(?:\.[A-Za-z0-9_@.~-]+)*(?:/[A-Za-z0-9_@.~-]+(?:\.[A-Za-z0-9_@.~-]+)*)*:\d+(?:-\d+)?)(?=$|[\s，。；、)）]|[\u4e00-\u9fff])`,
  'g'
)

/** `路径:12-20` / `路径:12` → 跳转目标；解析不了返回 null。 */
export function parseLineRef(token: string): EditorLineRef | null {
  const match = /^(.+):(\d+)(?:-(\d+))?$/.exec(token)
  if (!match) return null
  const from = Number(match[2])
  const to = match[3] ? Number(match[3]) : from
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1) return null
  return { rel: match[1], from, to: Math.max(from, to) }
}

/** 卡片上的短标签：文件名 + 行区间，完整路径放在 title 里。 */
export function refLabel(token: string): string {
  const match = /^(.+):(\d+)(?:-(\d+))?$/.exec(token)
  if (!match) return token
  const name = match[1].split('/').pop() || match[1]
  const range = match[3] ? `${match[2]}-${match[3]}` : match[2]
  return `${name} (${range})`
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `/技能名` 必须顶格或跟在分隔符后，并且后面紧跟空白/标点/中文，和输入框里的高亮规则一致。 */
export function skillRe(skillNames: string[] = []): RegExp | null {
  const names = skillNames.map(escapeRegExp).filter(Boolean)
  if (names.length === 0) return null
  return new RegExp(
    `(^|[^A-Za-z0-9_.~\\-/])\\/(${names.join('|')})(?=$|[\\s，。；、)）]|[\\u4e00-\\u9fff])`,
    'g'
  )
}

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'ref'; token: string; ref: EditorLineRef }
  | { kind: 'skill'; text: string }

interface Hit {
  from: number
  to: number
  segment: MessageSegment
}

/**
 * 把一段消息切成「普通文本 / 代码引用 / 技能」三种片段。
 * 引用优先，和引用重叠的片段直接丢掉，避免一个 token 套两层。
 */
/** 围栏代码块（``` 包裹）的区间：里面的 `x.js:12` 只是代码内容，不该变成胶囊。 */
function fencedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let open = -1
  let offset = 0
  for (const line of text.split('\n')) {
    const tick = line.indexOf('```')
    // 只认行首（允许缩进）的围栏；结束符后面的同一行文字不算围栏内容，
    // 历史消息里出现过 ```` 改为两个字` 这种粘贴，文字要留给气泡显示。
    if (tick >= 0 && line.slice(0, tick).trim() === '') {
      if (open < 0) open = offset
      else {
        const tail = line.slice(tick + 3)
        const gap = tail.length - tail.trimStart().length
        ranges.push([open, offset + tick + 3 + gap])
        open = -1
      }
    }
    offset += line.length + 1
  }
  if (open >= 0) ranges.push([open, text.length])
  return ranges
}

/**
 * 只摘掉「引用头 + 代码块」里由 inlineContexts 展开出来的代码块，用于用户消息的展示层：
 * 气泡里保留胶囊、不回显原始代码；用户自己敲的围栏代码（前面没有引用头）原样保留。
 */
export function stripFencedCode(text: string): string {
  const ranges = fencedRanges(text)
  if (ranges.length === 0) return text
  let out = ''
  let cursor = 0
  for (const [from, to] of ranges) {
    const head = out + text.slice(cursor, from)
    // 只有紧跟在引用头后面的围栏才是 inlineContexts 展开的代码块；
    // 用户自己敲进来的围栏代码没有引用头，必须原样留在气泡里，否则内容会凭空消失。
    const trimmedHead = head.replace(/[ \t]*\n+$/, '')
    if (!REF_HEADER_AT_END.test(trimmedHead)) continue
    out = head
    cursor = to
    // 展开后的消息是「引用头 + 代码块 + 空行 + 提问」，代码块拿掉后引用头和提问会各占一行。
    // 气泡里要跟输入框一致：引用头后面直接接同一行的文字，所以这里把空行收成一个空格。
    const trimmed = out.replace(/[ \t]*\n+$/, '')
    const header = REF_HEADER_AT_END.exec(trimmed)
    if (header && parseLineRef(header[1])) {
      const rest = text.slice(cursor).replace(/^\s*\n+/, '')
      // 紧跟着还是另一个引用头时先不合并，留给它自己的代码块处理
      const nextIsHeader = /^([A-Za-z0-9_@.~\-/]+:\d+(?:-\d+)?)(?:\n|$|（)/.test(rest)
      if (rest && !rest.startsWith('```') && !nextIsHeader) {
        out = `${trimmed} `
        cursor = text.length - rest.length
      }
    }
  }
  out += text.slice(cursor)
  // 围栏被移除后可能留下连续空行，压成单个空行
  return out.replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * 气泡文本末尾是否刚好停在一个引用头（代码块前面那一行）。
 * 允许带上「有未保存修改」的尾巴，和 `compileContextBlock` 的输出对齐。
 */
const REF_HEADER_AT_END =
  /(?:^|\n)([A-Za-z0-9_@.~\-/]+:\d+(?:-\d+)?)(?:（编辑器内有未保存修改）)?[ \t]*$/

export function splitMessageSegments(text: string, skillNames: string[] = []): MessageSegment[] {
  if (!text) return []
  const hits: Hit[] = []

  REF_RE.lastIndex = 0
  for (const match of text.matchAll(REF_RE)) {
    const token = match[2] || ''
    const ref = parseLineRef(token)
    if (!ref) continue
    const from = (match.index || 0) + (match[1]?.length || 0)
    hits.push({ from, to: from + token.length, segment: { kind: 'ref', token, ref } })
  }

  const re = skillRe(skillNames)
  if (re) {
    for (const match of text.matchAll(re)) {
      const name = match[2] || ''
      const from = (match.index || 0) + (match[1]?.length || 0)
      hits.push({ from, to: from + name.length + 1, segment: { kind: 'skill', text: `/${name}` } })
    }
  }

  const fences = fencedRanges(text)
  const outsideFence = (hit: Hit): boolean =>
    !fences.some(([a, b]) => hit.from >= a && hit.from < b)

  hits.sort((left, right) => left.from - right.from)
  const kept: Hit[] = []
  for (const hit of hits) {
    if (!outsideFence(hit)) continue
    const last = kept[kept.length - 1]
    if (last && hit.from < last.to) continue
    kept.push(hit)
  }

  const segments: MessageSegment[] = []
  let cursor = 0
  for (const hit of kept) {
    if (hit.from > cursor) segments.push({ kind: 'text', text: text.slice(cursor, hit.from) })
    segments.push(hit.segment)
    cursor = hit.to
  }
  if (cursor < text.length) segments.push({ kind: 'text', text: text.slice(cursor) })
  return segments
}
