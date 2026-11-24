/**
 * 输入框「/」选技能的纯逻辑：token 识别、过滤、选中替换。
 * 与 Vue 解耦，方便 node --experimental-strip-types 直接回归。
 */

export interface SkillOption {
  name: string
  description: string
}

/** 斜杠菜单里的快捷功能：选中后直接跳到对应页面，不往输入框里插文本。 */
export interface QuickAction {
  /** 菜单里展示与过滤用的标识，也是「/xxx」的 xxx。 */
  name: string
  description: string
  /** 目标页面：Git 面板 / 代码编辑器 / 进程管理器面板。 */
  page: 'git' | 'editor' | 'processes'
}

/** 内置快捷功能。技能来自会话/插件，不在这里。 */
export const QUICK_ACTIONS: QuickAction[] = [
  { name: 'git', description: '打开 Git 面板：查看改动、暂存并提交', page: 'git' },
  { name: 'edit', description: '打开代码编辑器，继续修改工作区文件', page: 'editor' },
  { name: 'ps', description: '打开进程管理器：查看状态、端口，一键结束进程', page: 'processes' }
]

/** 菜单条目：快捷功能 + 技能混排，active 下标在两段之间连续。 */
export interface SlashMenuItem {
  kind: 'action' | 'skill'
  name: string
  description: string
  page?: 'git' | 'editor' | 'processes'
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

/** 按名称/描述过滤快捷功能；名称命中的排前面。 */
export function filterQuickActions(query: string): QuickAction[] {
  const q = query.trim().toLowerCase()
  if (!q) return QUICK_ACTIONS
  const hits = QUICK_ACTIONS.filter(
    (action) =>
      action.name.toLowerCase().includes(q) || action.description.toLowerCase().includes(q)
  )
  return hits.sort((a, b) => {
    const rank = (action: QuickAction): number => (action.name.toLowerCase().startsWith(q) ? 0 : 1)
    return rank(a) - rank(b) || a.name.localeCompare(b.name)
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

/** 选中快捷功能：只把斜杠 token 去掉，光标回到 token 起点。 */
export function removeSlashToken(text: string, token: SlashToken): { text: string; caret: number } {
  const end = token.start + 1 + token.query.length
  return { text: text.slice(0, token.start) + text.slice(end), caret: token.start }
}
