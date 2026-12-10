import { existsSync, readdirSync, rmSync, statSync } from 'fs'
import { join, resolve, sep } from 'path'
import type { LocalSkillItem } from '../../../shared/local'
import { skillsDir } from '../paths'
import { installedPackageIds, packageDir } from './packagePaths'
import { readSkillMeta } from '../skill/meta'

/**
 * 本机技能：<数据根>/skills 的一级目录 + 安装包内的 skills/。
 * 包里的条目只读，随包目录一起安装/卸载，不允许单独删。
 */
export function listLocalSkills(): LocalSkillItem[] {
  const items = scanSkillRoot(skillsDir(), '')
  const seen = new Set(items.map((item) => item.name))
  for (const id of installedPackageIds()) {
    const dir = packageDir(id)
    if (!dir) continue
    for (const item of scanSkillRoot(join(dir, 'skills'), id)) {
      if (seen.has(item.name)) continue
      seen.add(item.name)
      items.push(item)
    }
  }
  return items
}

function scanSkillRoot(root: string, packageId: string): LocalSkillItem[] {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const items: LocalSkillItem[] = []
  const names = entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'zh'))
  for (const name of names) {
    if (name.startsWith('.')) continue
    const entry = entries.find((item) => item.name === name)
    if (!entry?.isDirectory()) continue
    const folder = join(root, name)
    const skillFile = join(folder, 'SKILL.md')
    try {
      const info = statSync(skillFile)
      if (!info.isFile()) continue
      const meta = readSkillMeta(skillFile)
      const measured = measure(folder)
      items.push({
        kind: 'skills',
        id: name,
        name: meta.name || name,
        description: meta.description,
        path: folder,
        fileCount: measured.files,
        size: measured.size,
        modifiedAt: measured.modifiedAt,
        error: '',
        ...(packageId ? { readonly: true, packageId } : {})
      })
    } catch {
      // 没有 SKILL.md 或刚好被删掉，不当成技能目录
    }
  }
  return items
}

/** 删除一个本机技能目录（id 是目录名）。 */
export function removeLocalSkill(id: string): void {
  const name = safeName(id)
  const folder = resolve(join(skillsDir(), name))
  if (!isUnder(folder, resolve(skillsDir()))) throw new Error('技能路径越界')
  const owner = installedPackageIds().find(
    (pkgId) => Boolean(packageDir(pkgId)) && existsSync(join(packageDir(pkgId), 'skills', name))
  )
  if (owner) throw new Error(`技能「${name}」来自安装包 ${owner}，请卸载或升级该安装包`)
  rmSync(folder, { recursive: true, force: true })
}

function measure(folder: string, depth = 0): { files: number; size: number; modifiedAt: string } {
  const out = { files: 0, size: 0, modifiedAt: '' }
  if (depth > 8) return out
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const file = join(folder, entry.name)
    try {
      if (entry.isDirectory()) {
        const inner = measure(file, depth + 1)
        out.files += inner.files
        out.size += inner.size
        if (inner.modifiedAt > out.modifiedAt) out.modifiedAt = inner.modifiedAt
      } else if (entry.isFile()) {
        const info = statSync(file)
        out.files += 1
        out.size += info.size
        const time = info.mtime.toISOString()
        if (time > out.modifiedAt) out.modifiedAt = time
      }
    } catch {
      // 单项读不到就跳过
    }
  }
  return out
}

function safeName(id: string): string {
  const name = String(id || '').trim()
  if (!name || name.includes('/') || name.includes('\\') || name.startsWith('.')) {
    throw new Error(`技能标识无效: ${id}`)
  }
  return name
}

function isUnder(file: string, root: string): boolean {
  return file === root || file.startsWith(root.endsWith(sep) ? root : root + sep)
}
