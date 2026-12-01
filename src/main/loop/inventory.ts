import { readdirSync, statSync } from 'fs'
import { arch, homedir, platform, release } from 'os'
import { join, resolve } from 'path'
import type {
  LoopInventory,
  LoopSkillInfo,
  LoopSkillSource,
  LoopSystemInfo
} from '../../shared/loop'
import { getWorkspace } from './agent/workspace'
import { listRecords, recordRoot } from './package/store'
import { userToolsDir } from './package/paths'
import { readSkillMeta } from './skill/meta'
import { listToolCatalog, toolNotes } from './tool'

/** 本机工具目录和技能目录，供设置页展示。 */
export function listInventory(): LoopInventory {
  return {
    toolsDir: userToolsDir(),
    tools: listToolCatalog(),
    skills: collectSkills(),
    toolNotes: toolNotes(),
    system: systemInfo()
  }
}

/**
 * 本机运行环境。os 用 Node/Electron 的平台名（darwin / win32 / linux），
 * 展示文案与中文名称由服务端负责，客户端只报事实。
 * osVersion 优先用 Electron 的系统版本（macOS 14.5.0、Windows 10.0.x），
 * 拿不到时退回内核版本。
 */
export function systemInfo(): LoopSystemInfo {
  return { os: platform(), osVersion: readOSVersion(), arch: arch() }
}

function readOSVersion(): string {
  const proc = process as NodeJS.Process & { getSystemVersion?: () => string }
  try {
    const version = String(proc.getSystemVersion?.() ?? '').trim()
    if (version) return version
  } catch {
    // 个别平台没有这个 API，退回内核版本
  }
  try {
    return release()
  } catch {
    return ''
  }
}

function collectSkills(): LoopSkillInfo[] {
  const home = homedir()
  const roots: { dir: string; source: LoopSkillSource }[] = [
    { dir: join(home, '.claude', 'skills'), source: 'claude' }
  ]
  const workspace = getWorkspace().trim()
  if (workspace) {
    roots.push({ dir: join(workspace, '.claude', 'skills'), source: 'project' })
  }
  roots.push({ dir: join(home, '.agents', 'skills'), source: 'agents' })
  for (const record of listRecords()) {
    roots.push({
      dir: join(recordRoot(record), 'skills'),
      source: 'package'
    })
  }

  const seen = new Set<string>()
  const skills: LoopSkillInfo[] = []
  for (const root of roots) {
    let entries
    try {
      entries = readdirSync(root.dir, { withFileTypes: true })
    } catch {
      continue
    }
    const names = entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'zh'))
    for (const name of names) {
      const folder = resolve(root.dir, name)
      const key = folder.replace(/[\\/]+$/, '')
      if (seen.has(key)) continue
      if (!isDirectory(folder) || !isFile(join(folder, 'SKILL.md'))) continue
      seen.add(key)
      const meta = readSkillMeta(join(folder, 'SKILL.md'))
      skills.push({
        id: `${root.source}:${name}`,
        name: meta.name || name,
        description: meta.description,
        folder,
        source: root.source
      })
    }
  }
  return skills
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
