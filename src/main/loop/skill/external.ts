import { readdirSync, readFileSync, existsSync, statSync } from 'fs'
import { homedir } from 'os'
import { basename, join, sep } from 'path'
import { parse as parseYaml } from 'yaml'

/**
 * 本机已有技能生态的导入：Claude Code（~/.claude/skills）与
 * OpenCode（~/.config/opencode/skill、~/.opencode/skill）。
 * 每个技能是一个含 SKILL.md 的目录，导入前先列出候选让用户挑选。
 */

export type ExternalSkillSource = 'claude' | 'opencode'

export interface ExternalSkillEntry {
  name: string
  path: string
  description: string
}

export interface ExternalSkillFile {
  relPath: string
  /** 文件内容 base64，渲染层解码后走服务端 import-files。 */
  base64: string
}

export interface ExternalSkillRead {
  name: string
  path: string
  files: ExternalSkillFile[]
}

const SKILL_FILE = 'SKILL.md'
const MAX_FILE_BYTES = 2 << 20
const MAX_FILES = 200
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', '__pycache__'])

/** 两个生态的候选根目录。目录可能不存在，存在才扫描。 */
function sourceRoots(source: ExternalSkillSource): string[] {
  const home = homedir()
  if (source === 'claude') {
    return [join(home, '.claude', 'skills')]
  }
  // OpenCode 历史上用单数 skill，新版用复数 skills，两个都要扫。
  return [
    join(home, '.config', 'opencode', 'skill'),
    join(home, '.config', 'opencode', 'skills'),
    join(home, '.opencode', 'skill'),
    join(home, '.opencode', 'skills')
  ]
}

function normalizeSource(source: unknown): ExternalSkillSource {
  return source === 'claude' ? 'claude' : 'opencode'
}

/** 解析 SKILL.md 头部的 name / description（YAML frontmatter）。 */
function parseSkillMeta(content: string): { name: string; description: string } {
  const head = content.slice(0, 8000)
  const match = head.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (match) {
    try {
      const data = parseYaml(match[1]) as Record<string, unknown> | null
      // description 常写成 `>` / `|` 折叠块，按 YAML 解析才不会只剩一个 ">"。
      const name = typeof data?.name === 'string' ? data.name.trim() : ''
      const description =
        typeof data?.description === 'string' ? data.description.trim().replace(/\s+/g, ' ') : ''
      if (name || description) return { name, description }
    } catch {
      // YAML 不合法时退回逐行解析，尽量给出可读的候选。
    }
  }
  let name = ''
  let description = ''
  const body = match ? match[1] : head
  for (const line of body.split(/\r?\n/)) {
    const pair = line.match(/^(name|description)\s*:\s*(.+)\s*$/)
    if (!pair) continue
    const value = pair[2].trim().replace(/^["']|["']$/g, '')
    if (value === '>' || value === '|') continue
    if (pair[1] === 'name' && !name) name = value
    if (pair[1] === 'description' && !description) description = value
    if (name && description) break
  }
  return { name, description }
}

/** 列出某个生态下所有含 SKILL.md 的一级技能目录。 */
export function listExternalSkills(source: unknown): ExternalSkillEntry[] {
  const kind = normalizeSource(source)
  const list: ExternalSkillEntry[] = []
  const seen = new Set<string>()
  for (const root of sourceRoots(kind)) {
    if (!existsSync(root)) continue
    let dirs: string[]
    try {
      dirs = readdirSync(root).filter((name) => {
        if (name.startsWith('.')) return false
        try {
          return statSync(join(root, name)).isDirectory()
        } catch {
          return false
        }
      })
    } catch {
      continue
    }
    for (const dir of dirs) {
      const skillFile = join(root, dir, SKILL_FILE)
      if (!existsSync(skillFile)) continue
      if (seen.has(dir)) continue
      seen.add(dir)
      let meta = { name: '', description: '' }
      try {
        meta = parseSkillMeta(readFileSync(skillFile, 'utf8'))
      } catch {
        // 读不了正文就按目录名展示。
      }
      list.push({
        name: meta.name || dir,
        path: join(root, dir),
        description: meta.description
      })
    }
  }
  list.sort((a, b) => a.name.localeCompare(b.name))
  return list
}

/**
 * 找到某个外部技能的目录（Claude Code / OpenCode）。
 * 列表里展示的是 SKILL.md 的 name，目录名可能和它不同，所以两种都试。
 */
export function resolveExternalSkillRoot(source: unknown, name: string): string {
  const kind = normalizeSource(source)
  const wanted = String(name || '').trim()
  if (!wanted || wanted.includes('/') || wanted.includes('\\') || wanted.includes('..')) {
    throw new Error('技能名无效')
  }
  const root =
    sourceRoots(kind)
      .map((dir) => join(dir, wanted))
      .find((dir) => existsSync(join(dir, SKILL_FILE)) && statSync(dir).isDirectory()) ||
    listExternalSkills(kind).find((item) => item.name === wanted)?.path
  if (!root)
    throw new Error(
      `在 ${kind === 'claude' ? 'Claude Code' : 'OpenCode'} 技能目录里没找到「${wanted}」`
    )
  return root
}

/** 递归收集技能目录里的文件，跳过超大文件与依赖目录。 */
export function readExternalSkill(source: unknown, name: string): ExternalSkillRead {
  const kind = normalizeSource(source)
  const root = resolveExternalSkillRoot(kind, name)

  const files: ExternalSkillFile[] = []
  const walk = (dir: string, rel: string): void => {
    if (files.length >= MAX_FILES) return
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of entries.sort()) {
      if (entry.startsWith('.') || SKIP_DIRS.has(entry)) continue
      const abs = join(dir, entry)
      const relPath = rel ? `${rel}${sep === '\\' ? '/' : '/'}${entry}`.replace(/\\/g, '/') : entry
      let stat
      try {
        stat = statSync(abs)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        walk(abs, relPath)
      } else if (stat.isFile() && stat.size <= MAX_FILE_BYTES) {
        try {
          files.push({ relPath, base64: readFileSync(abs).toString('base64') })
        } catch {
          // 读不了的文件跳过，不阻塞整体导入。
        }
        if (files.length >= MAX_FILES) return
      }
    }
  }
  walk(root, '')
  if (!files.length) throw new Error('技能目录里没有可导入的文件')
  return { name: basename(root), path: root, files }
}
