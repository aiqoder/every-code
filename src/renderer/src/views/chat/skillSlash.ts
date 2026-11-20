/**
 * 输入框「/」选技能的纯逻辑：token 识别、过滤、选中替换。
 * 与 Vue 解耦，方便 node --experimental-strip-types 直接回归。
 */

export interface SkillOption {
  name: string
  description: string
}

/** 光标前正在输入的斜杠 token：start 是「/」的下标，query 是其后已输入的过滤词。 */
export interface SlashToken {
  start: number
  query: string
}

/**
 * 从光标向前找最近的「/」。token 必须顶格或跟在空白后，
 * 且「/」到光标之间不含空白；否则视为普通文本（路径、网址等）。
 */
export function findSlashToken(text: string, caret: number): SlashToken | null {
  if (caret < 1 || caret > text.length) return null
  for (let i = caret - 1; i >= 0; i--) {
    const ch = text[i]
    if (ch === '/') {
      if (i > 0 && !/\s/.test(text[i - 1])) return null
      return { start: i, query: text.slice(i + 1, caret) }
    }
    if (/\s/.test(ch)) return null
  }
  return null
}

/** 按名称/描述过滤技能；名称命中的排前面，其余按中文 locale 排序。 */
export function filterSkills(skills: SkillOption[], query: string): SkillOption[] {
  const q = query.trim().toLowerCase()
  if (!q) return skills
  const hits = skills.filter(
    (skill) => skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q)
  )
  return hits.sort((a, b) => {
    const rank = (skill: SkillOption): number => (skill.name.toLowerCase().includes(q) ? 0 : 1)
    return rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh')
  })
}

/** 选中技能：把斜杠 token 替换成「/技能名 」，光标落在末尾空格后。 */
export function applySkillPick(
  text: string,
  token: SlashToken,
  name: string
): { text: string; caret: number } {
  const insert = `/${name} `
  const end = token.start + 1 + token.query.length
  const next = text.slice(0, token.start) + insert + text.slice(end)
  return { text: next, caret: token.start + insert.length }
}
