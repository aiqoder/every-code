import { copyFileSync, cpSync, existsSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import type { LocalLibrary } from '../../../shared/local'
import { dataRoot, legacyCapabilitiesDir, mcpDir, skillsDir, toolsDir } from '../paths'
import { isValidSlug } from './connector'
import { listLocalMcp } from './mcp'
import { listLocalSkills } from './skills'
import { listLocalTools } from './tools'

/** 本机能力目录快照。 */
export function listLocalLibrary(): LocalLibrary {
  migrateLegacyCapabilities()
  const notes: string[] = []
  return {
    root: dataRoot(),
    tools: listLocalTools(),
    skills: listLocalSkills(),
    mcp: listLocalMcp(),
    notes
  }
}

let migrated = false

/**
 * 旧能力中心（capabilities/{tools,skills,connectors}）一次性复制到新目录。
 *
 * 只复制、不移动：旧文件留在原处，用户确认不再需要后可以自行删除。
 * 目标已存在时跳过，重复启动不会覆盖新内容。
 */
export function migrateLegacyCapabilities(): void {
  if (migrated) return
  migrated = true
  try {
    copyLegacyTools()
    copyLegacySkills()
    copyLegacyConnectors()
  } catch {
    // 迁移失败不影响使用；旧文件仍在，用户也可以手动复制。
  }
}

function legacyDir(kind: 'tools' | 'skills' | 'connectors'): string {
  return join(legacyCapabilitiesDir(), kind)
}

function copyLegacyTools(): void {
  const from = legacyDir('tools')
  if (!existsSync(from)) return
  for (const name of safeEntries(from)) {
    if (!name.endsWith('.js') || name.startsWith('.')) continue
    const source = join(from, name)
    if (!isFile(source)) continue
    const dest = join(toolsDir(), name)
    if (existsSync(dest)) continue
    copyFileSync(source, dest)
  }
}

function copyLegacySkills(): void {
  const from = legacyDir('skills')
  if (!existsSync(from)) return
  for (const name of safeEntries(from)) {
    if (name.startsWith('.')) continue
    const source = join(from, name)
    if (!isDirectory(source) || !existsSync(join(source, 'SKILL.md'))) continue
    const dest = join(skillsDir(), name)
    if (existsSync(dest)) continue
    cpSync(source, dest, { recursive: true })
  }
}

function copyLegacyConnectors(): void {
  const from = legacyDir('connectors')
  if (!existsSync(from)) return
  for (const name of safeEntries(from)) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue
    const slug = name.slice(0, -5)
    if (!isValidSlug(slug)) continue
    const source = join(from, name)
    if (!isFile(source)) continue
    const dest = join(mcpDir(), name)
    if (existsSync(dest)) continue
    copyFileSync(source, dest)
  }
}

function safeEntries(dir: string): string[] {
  try {
    return readdirSync(dir).sort((a, b) => a.localeCompare(b, 'zh'))
  } catch {
    return []
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

function isDirectory(file: string): boolean {
  try {
    return statSync(file).isDirectory()
  } catch {
    return false
  }
}
