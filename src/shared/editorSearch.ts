/**
 * 文件搜索排序与「选中行送对话」的文本编译。
 *
 * 纯函数，主进程（索引返回前排序）和渲染进程（同一套排序做本地兜底、
 * 编译上下文）共用，方便直接写单测，不依赖 Electron。
 */

import type { EditorContextBlock, EditorFileHit } from './editor'

/** 一次送进对话的上限：超出就截断并提示。 */
export const MAX_CONTEXT_LINES = 400
export const MAX_CONTEXT_CHARS = 16000

const BOUNDARY_CHARS = new Set(['/', '\\', '-', '_', '.', ' ', '@', ':'])

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true
  const prev = text[index - 1]
  const cur = text[index]
  if (BOUNDARY_CHARS.has(prev)) return true
  // camelCase 大写切换也算边界
  return prev >= 'a' && prev <= 'z' && cur >= 'A' && cur <= 'Z'
}

/** 子序列匹配打分：连续命中、词边界命中、靠前命中得分高。返回 null 表示不匹配。 */
function scoreSubsequence(text: string, query: string): number | null {
  let cursor = 0
  let lastHit = -2
  let score = 0
  for (const ch of query) {
    const index = text.indexOf(ch, cursor)
    if (index < 0) return null
    if (index === lastHit + 1) score += 10
    if (isBoundary(text, index)) score += 14
    // 命中越靠后越散，扣分；但不至于把长路径直接判死
    score -= Math.min(index - cursor, 8)
    lastHit = index
    cursor = index + 1
  }
  score -= (text.length - query.length) * 0.15
  return score
}

/**
 * 单个候选与查询的相关度。0 表示不匹配。
 * 顺序：文件名全等 > 文件名前缀 > 文件名子序列 > 全路径子序列 > 全路径子串。
 */
export function scoreFileHit(hit: Pick<EditorFileHit, 'rel' | 'name'>, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const name = hit.name.toLowerCase()
  const rel = hit.rel.toLowerCase()
  const depth = rel.split('/').length - 1

  if (name === q) return 10000 - depth
  if (name.startsWith(q)) return 9000 - (name.length - q.length) - depth
  const nameScore = scoreSubsequence(name, q)
  if (nameScore != null) return 8000 + nameScore - depth
  // 带路径分隔符的查询直接比整条路径，避免把目录名也当子序列乱配
  if (q.includes('/')) {
    const relScore = scoreSubsequence(rel, q)
    if (relScore != null) return 5000 + relScore
    return rel.includes(q) ? 4000 - depth : 0
  }
  const relScore = scoreSubsequence(rel, q)
  if (relScore != null) return 6000 + relScore - depth * 2
  return rel.includes(q) ? 5000 - depth : 0
}

/** 按相关度排序后截断。分数相同按路径深度、名字长度、字典序稳定排序。 */
export function rankFileHits<T extends EditorFileHit>(
  items: T[],
  query: string,
  limit: number
): T[] {
  const scored = items
    .map((item) => ({ item, score: scoreFileHit(item, query) }))
    .filter((entry) => entry.score > 0)
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const da = a.item.rel.split('/').length
    const db = b.item.rel.split('/').length
    if (da !== db) return da - db
    if (a.item.rel.length !== b.item.rel.length) return a.item.rel.length - b.item.rel.length
    return a.item.rel.localeCompare(b.item.rel)
  })
  return scored.slice(0, limit).map((entry) => entry.item)
}

function blockKey(block: EditorContextBlock): string {
  return `${block.rel}:${block.from}-${block.to}`
}

function blockLines(block: EditorContextBlock): number {
  return block.to - block.from + 1
}

export interface MergeContextResult {
  blocks: EditorContextBlock[]
  /** 因为超出上限没放进去的段数 */
  dropped: number
}

/** 合并新选中的代码：去重、保持原顺序、按行数与字符数封顶。 */
export function mergeContextBlocks(
  existing: EditorContextBlock[],
  incoming: EditorContextBlock[]
): MergeContextResult {
  const blocks = [...existing]
  const keys = new Set(blocks.map(blockKey))
  let lines = blocks.reduce((sum, block) => sum + blockLines(block), 0)
  let chars = blocks.reduce((sum, block) => sum + block.text.length, 0)
  let dropped = 0
  for (const block of incoming) {
    const key = blockKey(block)
    if (keys.has(key)) continue
    const addLines = blockLines(block)
    const addChars = block.text.length
    if (lines + addLines > MAX_CONTEXT_LINES || chars + addChars > MAX_CONTEXT_CHARS) {
      dropped += 1
      continue
    }
    keys.add(key)
    blocks.push(block)
    lines += addLines
    chars += addChars
  }
  return { blocks, dropped }
}

/** 粗估 token：中英混排按 3.5 字符一个 token 算，只用来提示预算。 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5)
}

/** 引用头：相对路径:12-20，单行时只写一个行号。 */
export function contextHeader(block: EditorContextBlock): string {
  const range = block.from === block.to ? `${block.from}` : `${block.from}-${block.to}`
  return `${block.rel}:${range}`
}

/**
 * 单个上下文块：`相对路径:起止行` + 围栏代码。
 * 模型能直接按路径和行号回读原文，界面也能把开头的引用头渲染成胶囊。
 */
export function compileContextBlock(block: EditorContextBlock): string {
  const dirty = block.dirty ? '（编辑器内有未保存修改）' : ''
  return `${contextHeader(block)}${dirty}\n\`\`\`${block.language}\n${block.text}\n\`\`\``
}

/**
 * 把选中的代码编译成消息前缀。
 * 格式是 `相对路径:起止行`，模型能直接按路径和行号回读原文。
 */
export function compileContexts(blocks: EditorContextBlock[]): string {
  if (blocks.length === 0) return ''
  return blocks.map(compileContextBlock).join('\n\n')
}

/**
 * 把输入框里的引用头就地展开成「引用头 + 代码块」，而不是再拼一份到消息最前面。
 * 这样消息里每条引用只出现一次，胶囊、代码、提问各就各位。
 */
export function inlineContexts(text: string, blocks: EditorContextBlock[]): string {
  if (blocks.length === 0) return text
  let body = text
  for (const block of blocks) {
    const header = contextHeader(block)
    const at = body.indexOf(header)
    if (at < 0) continue
    // 引用后面的文字必须另起空行：围栏代码块的结束符只能独占一行，
    // 跟在 ``` 后面的文字（哪怕只隔了一个空格）都会被当成代码内容吞掉。
    let after = body.slice(at + header.length).replace(/^[ \t]*/, '')
    if (after && !after.startsWith('\n\n')) after = `\n\n${after.replace(/^\n+/, '')}`
    body = body.slice(0, at) + compileContextBlock(block) + after
  }
  return body
}
