import { existsSync, readFileSync, readdirSync } from 'fs'
import { join, extname, resolve, sep } from 'path'
import type { LoopPackage, LoopPackageSkill, LoopPackageTool } from '../../../shared/loop'
import { readSkillMeta } from '../skill/meta'
import { inspectJsTools } from '../tool/jsTool'
import type { Manifest } from './manifest'
import { PROMPT_FILE } from './manifest'
import {
  packageEnvConfigured,
  listRecords,
  readInstalledManifest,
  recordRoot,
  type PackageRecord
} from './store'

const maxAvatarBytes = 512 * 1024
const uiEntry = join('ui', 'index.html')

export function listPackageViews(): LoopPackage[] {
  const tools = inspectJsTools().tools
  const views: LoopPackage[] = []
  for (const record of listRecords()) {
    try {
      const own = tools.filter((tool) => tool.packageId === record.id)
      views.push(toView(record, own))
    } catch {
      // 安装目录损坏时跳过，不让整个列表失败
    }
  }
  return views
}

export function packageView(id: string): LoopPackage | null {
  return listPackageViews().find((item) => item.id === id) ?? null
}

function toView(
  record: PackageRecord,
  tools: {
    name: string
    description: string
    parameters: LoopPackageTool['parameters']
  }[]
): LoopPackage {
  const root = recordRoot(record)
  const manifest = readInstalledManifest(record)
  const promptFile = under(root, PROMPT_FILE)
  return {
    id: record.id,
    name: manifest.name,
    description: manifest.description,
    version: record.version,
    author: manifest.author,
    avatar: avatarOf(root, manifest.avatar),
    systemPrompt: existsSync(promptFile) ? readFileSync(promptFile, 'utf8') : '',
    maxSteps: manifest.maxSteps,
    remoteId: record.remoteId,
    skills: skillsOf(root, manifest),
    // 用户在客户端勾选过就以勾选为准，否则沿用 manifest 的声明。
    predefinedTools: record.predefinedTools ?? manifest.predefinedTools,
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters.map((param) => ({
        name: param.name,
        type: param.type,
        description: param.description,
        required: param.required
      }))
    })),
    hasUi: existsSync(join(root, uiEntry)),
    configured: packageEnvConfigured(record.id),
    installDir: root
  }
}

function skillsOf(root: string, manifest: Manifest): LoopPackageSkill[] {
  const base = join(root, 'skills')
  const names = manifest.skills.length > 0 ? manifest.skills : scanSkillNames(base)
  return names.map((name) => {
    const folder = join(base, name)
    const meta = readSkillMeta(join(folder, 'SKILL.md'))
    return {
      name: meta.name || name,
      description: meta.description,
      folder
    }
  })
}

function scanSkillNames(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'SKILL.md')))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'zh'))
  } catch {
    return []
  }
}

const avatarTypes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

/**
 * 头像按清单里的 avatar 读，未声明时退回包根的 icon.png。
 * 缺失、不是允许的图片类型、超过 512KB 或读取失败都按空处理。
 */
function avatarOf(root: string, declared: string): string {
  const candidates = [declared.trim(), 'icon.png'].filter(Boolean)
  for (const rel of candidates) {
    try {
      const file = under(root, rel)
      const type = avatarTypes[extname(file).toLowerCase()]
      if (!type) continue
      const bytes = readFileSync(file)
      if (bytes.length > maxAvatarBytes || bytes.length === 0) continue
      return `data:${type};base64,${bytes.toString('base64')}`
    } catch {
      // 路径越界、文件不存在或不可读：换下一个候选。
    }
  }
  return ''
}

function under(root: string, rel: string): string {
  const parts = rel.split(/[/\\]/).filter((part) => part && part !== '.')
  if (parts.some((part) => part === '..')) throw new Error('路径不能包含 ..')
  const base = resolve(root)
  const abs = resolve(base, ...parts)
  if (abs !== base && !abs.startsWith(base + sep)) throw new Error('路径越界')
  return abs
}
