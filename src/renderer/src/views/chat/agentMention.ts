/**
 * @ 召唤的纯逻辑：token 识别、候选过滤、选中替换、以及发送前把 @ 展开成标记。
 *
 * 和 Vue 解耦，方便 node --experimental-strip-types 直接回归（见 tests/agent-mention.test.mjs）。
 */

/** 菜单里一个候选智能体。 */
export interface MentionAgent {
  agentId: string
  name: string
  description?: string
  avatar?: string
}

/** 光标前正在输入的 @ token：start 是「@」的下标，query 是其后已输入的过滤词。 */
export interface MentionToken {
  start: number
  query: string
}

/**
 * 从光标向前找最近的「@」。token 必须顶格或跟在空白后，
 * 且「@」到光标之间不含空白；否则视为普通文本（邮件地址、代码里的装饰符等）。
 */
export function findMentionToken(text: string, caret: number): MentionToken | null {
  if (caret < 1 || caret > text.length) return null
  for (let i = caret - 1; i >= 0; i--) {
    const ch = text[i]
    if (ch === '@') {
      if (i > 0 && !/\s/.test(text[i - 1])) return null
      return { start: i, query: text.slice(i + 1, caret) }
    }
    if (/\s/.test(ch)) return null
  }
  return null
}

/** 过滤候选：名称命中的排前面；描述命中排后面；再按名称排序。 */
export function filterMentionAgents(
  agents: MentionAgent[],
  query: string,
  excludeAgentId = ''
): MentionAgent[] {
  const q = query.trim().toLowerCase()
  const base = agents.filter((agent) => agent.agentId && agent.agentId !== excludeAgentId)
  if (!q) return base
  const hits = base.filter(
    (agent) =>
      agent.name.toLowerCase().includes(q) || (agent.description || '').toLowerCase().includes(q)
  )
  return hits.sort((a, b) => {
    const rank = (agent: MentionAgent): number => (agent.name.toLowerCase().includes(q) ? 0 : 1)
    return rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh')
  })
}

/** 选中候选：把 @ token 替换成「@名称 」，光标落在末尾空格后。 */
export function applyMentionPick(
  text: string,
  token: MentionToken,
  name: string
): { text: string; caret: number } {
  const insert = `@${name} `
  const end = token.start + 1 + token.query.length
  const next = text.slice(0, token.start) + insert + text.slice(end)
  return { text: next, caret: token.start + insert.length }
}

/** 消息展开后的提及标记：一个智能体一条，和主智能体的系统提示词约定一致。 */
export function mentionMarkup(agent: MentionAgent): string {
  return `<agent-mention id="${agent.agentId}" name="${agent.name}" />`
}

/**
 * 发送前把消息里的 `@名称` 展开成机器可读的 `<agent-mention>` 块，追加在正文末尾。
 *
 * 正文里的 @ 原样保留（用户看得懂、气泡里也还是它），标记只给模型看。
 * 名称按长度从长到短匹配，避免「代码审查」把「代码审查员」吃掉。
 * 同一个智能体只展开一次。
 */
export function expandMentions(
  text: string,
  agents: MentionAgent[]
): { content: string; mentions: MentionAgent[] } {
  // 逐个 @ 出现点做最长匹配：先算出所有「@名称」的区间，长名字先占位，
  // 被更长区间覆盖的短名字（「@审查」之于「@审查员」）直接丢弃。
  const hits: Array<{ agent: MentionAgent; from: number; to: number }> = []
  for (const agent of agents) {
    if (!agent.agentId || !agent.name.trim()) continue
    const needle = `@${agent.name}`
    let at = text.indexOf(needle)
    while (at >= 0) {
      hits.push({ agent, from: at, to: at + needle.length })
      at = text.indexOf(needle, at + needle.length)
    }
  }
  hits.sort((a, b) => b.to - b.from - (a.to - a.from))
  const kept: typeof hits = []
  for (const hit of hits) {
    if (kept.some((item) => hit.from < item.to && item.from < hit.to)) continue
    kept.push(hit)
  }
  const picked: MentionAgent[] = []
  for (const hit of kept.sort((a, b) => a.from - b.from)) {
    if (picked.some((item) => item.agentId === hit.agent.agentId)) continue
    picked.push(hit.agent)
  }
  if (!picked.length) return { content: text, mentions: [] }
  const marks = picked.map(mentionMarkup).join('\n')
  return { content: `${text}\n\n${marks}`, mentions: picked }
}

/** 气泡展示用：去掉末尾的提及标记块，只留用户原话和 @ 文本。 */
export function stripMentionMarkup(text: string): string {
  return text
    .replace(/(?:\r?\n){2,}<agent-mention[^>]*\/>(?:\r?\n<agent-mention[^>]*\/>)*\s*$/g, '')
    .trim()
}

/** 从历史消息里解析出被 @ 的智能体（标记块可能被别的文本隔开，逐行找）。 */
export function parseMentions(text: string): MentionAgent[] {
  const out: MentionAgent[] = []
  const re = /<agent-mention\s+id="([^"]*)"\s+name="([^"]*)"\s*\/>/g
  for (const match of text.matchAll(re)) {
    const agentId = match[1] || ''
    const name = match[2] || ''
    if (!agentId || out.some((item) => item.agentId === agentId)) continue
    out.push({ agentId, name })
  }
  return out
}
