import { parse } from 'yaml'
import { compareVersions, parseVersion } from './version'

const idPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/
const maxSteps = 999

/** 系统提示词文件名固定为包根的 prompt.md，不在 manifest.yaml 里声明。 */
export const PROMPT_FILE = 'prompt.md'

export interface Manifest {
  id: string
  name: string
  description: string
  version: string
  author: string
  minClientVersion: string
  avatar: string
  maxSteps: number
  skills: string[]
  /**
   * 选装的服务端预定义工具名（read/edit/grep...）。
   * undefined 表示没声明，交服务端用默认名单；空数组表示一个都不装。
   */
  predefinedTools?: string[]
}

/**
 * 解析并校验 manifest.yaml。字段与 chengzi .cpk 清单对齐。
 *
 * 清单不再声明 env：宿主不认识插件的配置项，界面和字段由包里的
 * ui/index.html 自己决定。老包里写着的 env: 会被忽略，不报错。
 *
 * 清单也不再声明 systemPrompt：提示词固定读包根的 prompt.md。
 * 老包里写着的 systemPrompt: 会被忽略，不报错。
 */
export function parseManifest(text: string): Manifest {
  let raw: unknown
  try {
    raw = parse(text.replace(/^\uFEFF/, ''))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`manifest.yaml 解析失败: ${message}`, { cause: err })
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest.yaml 必须是映射')
  }
  const record = raw as Record<string, unknown>
  const manifest: Manifest = {
    id: textOf(record.id),
    name: textOf(record.name),
    description: textOf(record.description),
    version: textOf(record.version),
    author: textOf(record.author),
    minClientVersion: textOf(record.minClientVersion),
    avatar: textOf(record.avatar),
    maxSteps: numberOf(record.maxSteps),
    skills: stringList(record.skills)
  }
  if (record.predefinedTools != null) {
    manifest.predefinedTools = stringList(record.predefinedTools)
  }
  validateManifest(manifest)
  return manifest
}

function validateManifest(manifest: Manifest): void {
  if (!idPattern.test(manifest.id)) {
    throw new Error(`manifest: id 无效（小写字母或数字开头，可含 - _ .，最长 64）: ${manifest.id}`)
  }
  if (!manifest.name) throw new Error('manifest: name 不能为空')
  if ([...manifest.name].length > 128) throw new Error('manifest: name 不能超过 128 字')
  if ([...manifest.description].length > 512)
    throw new Error('manifest: description 不能超过 512 字')
  try {
    parseVersion(manifest.version)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`manifest: version 无效: ${message}`, { cause: err })
  }
  if (manifest.minClientVersion) {
    try {
      parseVersion(manifest.minClientVersion)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`manifest: minClientVersion 无效: ${message}`, { cause: err })
    }
  }
  if (manifest.avatar) assertRelPath(manifest.avatar, 'avatar')
  if (manifest.maxSteps < 0 || manifest.maxSteps > maxSteps) {
    throw new Error(`manifest: maxSteps 需在 0-${maxSteps} 之间`)
  }
  const seenSkills = new Set<string>()
  for (const skill of manifest.skills) {
    if (!skill || skill === '.' || skill === '..' || /[\\/]/.test(skill)) {
      throw new Error(`manifest: 技能目录名无效: ${skill}`)
    }
    if (seenSkills.has(skill)) throw new Error(`manifest: 技能目录重复: ${skill}`)
    seenSkills.add(skill)
  }
  const seenPredefined = new Set<string>()
  for (const name of manifest.predefinedTools ?? []) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)) {
      throw new Error(`manifest: predefinedTools 名称无效: ${name}`)
    }
    const key = name.toLowerCase()
    if (seenPredefined.has(key)) throw new Error(`manifest: predefinedTools 重复: ${name}`)
    seenPredefined.add(key)
  }
}

export function assertClientVersion(minClientVersion: string, current: string): void {
  if (!minClientVersion) return
  if (compareVersions(current, minClientVersion) < 0) {
    throw new Error(`该插件要求客户端版本 ≥ ${minClientVersion}（当前 ${current}）`)
  }
}

function assertRelPath(value: string, label: string): void {
  if (value.startsWith('/') || value.startsWith('\\')) {
    throw new Error(`manifest: ${label} 不允许绝对路径`)
  }
  const parts = value.split(/[/\\]/)
  if (parts.some((part) => part === '..')) {
    throw new Error(`manifest: ${label} 不允许包含 ..`)
  }
}

function stringList(value: unknown): string[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw new Error('manifest: skills 必须是列表')
  return value.map((item) => textOf(item))
}

function textOf(value: unknown): string {
  if (value == null) return ''
  return String(value).trim()
}

function numberOf(value: unknown): number {
  if (value == null || value === '') return 0
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) throw new Error('manifest: maxSteps 无效')
  return parsed
}
