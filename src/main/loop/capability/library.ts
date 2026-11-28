import {
  copyFileSync,
  mkdirSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { basename, join, resolve } from 'path'
import type {
  CapabilityConnectorItem,
  CapabilityLibrary,
  CapabilitySkillItem,
  CapabilityToolItem,
  CapabilityKind,
  ConnectorConfig
} from '../../../shared/capability'
import { capabilityDir, capabilitiesRoot } from '../package/paths'
import { extractPackage, readPackageZip } from '../package/zip'
import { readSkillMeta } from '../skill/meta'
import { describeToolFile } from '../tool/jsTool'
import { connectorSlug, isValidSlug, parseConnector, readConnectorFile } from './connector'
import { dirStat, hashDir, hashFile } from './hash'

/**
 * 能力中心总目录：~/.every-buddy/capabilities/{tools,skills,connectors}。
 * 这里只放「原件」。智能体用的是 agents/<id>/ 下的副本，见 bindings.ts。
 */
const maxSkillBytes = 64 * 1024 * 1024
const maxSkillFiles = 2000

export function listLibrary(): CapabilityLibrary {
  const toolsDir = capabilityDir('tools')
  const skillsDir = capabilityDir('skills')
  const connectorsDir = capabilityDir('connectors')
  return {
    root: capabilitiesRoot(),
    tools: listDir(toolsDir)
      .filter((name) => name.toLowerCase().endsWith('.js'))
      .map((name) => toolItem(join(toolsDir, name)))
      .sort((a, b) => a.id.localeCompare(b.id, 'zh')),
    skills: listDir(skillsDir, true)
      .map((name) => skillItem(join(skillsDir, name)))
      .sort((a, b) => a.id.localeCompare(b.id, 'zh')),
    connectors: listDir(connectorsDir)
      .filter((name) => name.toLowerCase().endsWith('.json'))
      .map((name) => connectorItem(join(connectorsDir, name)))
      .sort((a, b) => a.id.localeCompare(b.id, 'zh')),
    catalogs: {}
  }
}

/** 一个总目录原件的哈希：工具是文件哈希，技能是目录内容哈希，连接器是文件哈希。 */
export function sourceHashOf(kind: CapabilityKind, id: string): string {
  const source = sourcePath(kind, id)
  if (!existsSync(source)) throw new Error(`${kindLabel(kind)}原件已不存在: ${id}`)
  return hashOfPath(source)
}

export function hashOfPath(path: string): string {
  return statSync(path).isDirectory() ? hashDir(path) : hashFile(path)
}

/** 原件在总目录里的路径。id 先过字符集校验，防止拼出越界路径。 */
export function sourcePath(kind: CapabilityKind, id: string): string {
  const name = assertId(id)
  if (kind === 'tools') return join(capabilityDir('tools'), `${name}.js`)
  if (kind === 'skills') return join(capabilityDir('skills'), name)
  return join(capabilityDir('connectors'), `${name}.json`)
}

export function toolSourcePath(id: string): string {
  return sourcePath('tools', id)
}

// ---------- 导入 ----------

/**
 * 导入工具：把一个 .js 文件复制成 capabilities/tools/<id>.js。
 * id 默认用工具注册名；同名已存在时覆盖（更新原件），智能体里的副本不动。
 */
export function importTool(file: string, id?: string): CapabilityToolItem {
  const source = resolve((file || '').trim())
  if (!source.toLowerCase().endsWith('.js')) throw new Error('工具必须是 .js 文件')
  const def = describeToolFile(source)
  const name = (id || '').trim() || def.name
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(name)) {
    throw new Error(`工具名称无效（小写字母开头，只含小写字母、数字、下划线）: ${name}`)
  }
  const dest = join(capabilityDir('tools'), `${name}.js`)
  mkdirSync(capabilityDir('tools'), { recursive: true })
  copyReplacing(source, dest, false)
  return toolItem(dest)
}

/**
 * 导入技能：把一个含 SKILL.md 的目录（或一个这样的 zip）复制成 capabilities/skills/<id>/。
 * id 默认用 SKILL.md 里的 name，没有就用目录名。
 */
export function importSkill(path: string, id?: string): CapabilitySkillItem {
  const source = resolve((path || '').trim())
  let staged = ''
  let root = source
  if (!existsSync(root)) throw new Error('技能目录不存在')
  if (statSync(root).isFile()) {
    // zip：解到临时目录，根下（或唯一一层子目录里）要有 SKILL.md。
    staged = join(capabilitiesRoot(), `.import-${process.pid}-${Date.now()}`)
    const files = readPackageZip(readFileSync(root))
    extractPackage(files, staged)
    root = staged
    if (!existsSync(join(root, 'SKILL.md'))) {
      const children = listDir(root, true)
      if (children.length === 1) root = join(root, children[0])
    }
  }
  try {
    if (!existsSync(join(root, 'SKILL.md'))) throw new Error('技能目录里没有 SKILL.md')
    const stat = dirStat(root)
    if (stat.size > maxSkillBytes) throw new Error('技能超过 64MB')
    if (stat.fileCount > maxSkillFiles) throw new Error('技能文件超过 2000 个')
    const meta = readSkillMeta(join(root, 'SKILL.md'))
    const dirName = (id || '').trim() || meta.name || basename(source).replace(/\.zip$/i, '')
    const name = sanitizeSkillId(dirName)
    mkdirSync(capabilityDir('skills'), { recursive: true })
    const dest = join(capabilityDir('skills'), name)
    copyReplacing(root, dest, true)
    return skillItem(dest)
  } finally {
    if (staged) rmSync(staged, { recursive: true, force: true })
  }
}

/** 导入连接器：复制一个 JSON 文件，或直接按配置对象落成 <slug>.json。 */
export function importConnector(input: string | Record<string, unknown>, slug?: string): string {
  const dir = capabilityDir('connectors')
  mkdirSync(dir, { recursive: true })
  if (typeof input === 'string') {
    const source = resolve(input.trim())
    const config = readConnectorFile(source)
    const name = (slug || '').trim() || connectorSlug(basename(source))
    if (!isValidSlug(name)) throw new Error(`连接器标识无效: ${name}`)
    const dest = join(dir, `${name}.json`)
    writeFileSync(dest, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
    return name
  }
  const config = parseConnector(input)
  const name = (slug || '').trim()
  if (!isValidSlug(name)) throw new Error(`连接器标识无效: ${name}`)
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  return name
}

/** 保存连接器配置（能力中心里的原件）。 */
export function saveConnector(slug: string, config: ConnectorConfig): void {
  const name = assertId(slug)
  writeFileSync(
    join(capabilityDir('connectors'), `${name}.json`),
    `${JSON.stringify(config, null, 2)}\n`,
    'utf8'
  )
}

export function readConnector(slug: string): ConnectorConfig {
  return readConnectorFile(sourcePath('connectors', assertId(slug)))
}

/** 移除总目录原件。已复制到智能体目录的副本不受影响，只是不能再绑定到新智能体。 */
export function removeCapability(kind: CapabilityKind, id: string): void {
  const source = sourcePath(kind, id)
  if (!existsSync(source)) throw new Error(`${kindLabel(kind)}不存在: ${id}`)
  rmSync(source, { recursive: true, force: true })
}

/**
 * 旧版的用户工具目录（~/.every-buddy/tools/*.js）是全局工具。升级后把它们收进能力中心，
 * 之后由用户决定绑定给哪些智能体。只复制总目录里没有的文件，原件留在原地不删。
 */
export function migrateLegacyUserTools(): number {
  const legacy = join(capabilitiesRoot(), '..', 'tools')
  if (!existsSync(legacy)) return 0
  let moved = 0
  for (const name of listDir(legacy)) {
    if (!name.toLowerCase().endsWith('.js') || name === 'README.txt') continue
    const dest = join(capabilityDir('tools'), name)
    if (existsSync(dest)) continue
    try {
      describeToolFile(join(legacy, name))
      copyFileSync(join(legacy, name), dest)
      moved += 1
    } catch {
      // 不合规的工具不搬：留在旧目录，不进能力中心。
    }
  }
  return moved
}

// ---------- 条目 ----------

function toolItem(file: string): CapabilityToolItem {
  const info = statSync(file)
  const item: CapabilityToolItem = {
    kind: 'tools',
    id: file.replace(/\.js$/i, '').split(/[/\\]/).pop() || '',
    name: '',
    toolVersion: '',
    description: '',
    parameters: [],
    path: file,
    size: info.size,
    modifiedAt: info.mtime.toISOString(),
    error: ''
  }
  try {
    const def = describeToolFile(file)
    item.name = def.name
    item.toolVersion = def.toolVersion
    item.description = def.description
    item.parameters = def.parameters
  } catch (err) {
    item.error = err instanceof Error ? err.message : String(err)
  }
  return item
}

function skillItem(dir: string): CapabilitySkillItem {
  const info = statSync(dir)
  const stat = dirStat(dir)
  const item: CapabilitySkillItem = {
    kind: 'skills',
    id: basename(dir),
    name: basename(dir),
    description: '',
    path: dir,
    fileCount: stat.fileCount,
    size: stat.size,
    modifiedAt: info.mtime.toISOString(),
    error: ''
  }
  try {
    const meta = readSkillMeta(join(dir, 'SKILL.md'))
    if (meta.name) item.name = meta.name
    item.description = meta.description
  } catch (err) {
    item.error = err instanceof Error ? err.message : String(err)
  }
  if (!existsSync(join(dir, 'SKILL.md'))) item.error = '缺少 SKILL.md'
  return item
}

function connectorItem(file: string): CapabilityConnectorItem {
  const info = statSync(file)
  const base = {
    id: connectorSlug(basename(file)),
    path: file,
    size: info.size,
    modifiedAt: info.mtime.toISOString()
  }
  try {
    const config = readConnectorFile(file)
    const secrets = { ...config.env, ...config.headers }
    const hasSecret = Object.values(secrets).some((value) => value.trim() !== '')
    const target =
      config.transport === 'stdio'
        ? [config.command, ...config.args].join(' ')
        : config.url
    return {
      ...base,
      kind: 'connectors',
      name: config.name || base.id,
      description: config.description,
      transport: config.transport,
      target,
      hasSecret,
      enabled: config.enabled,
      tools: config.tools,
      error: ''
    }
  } catch (err) {
    return {
      ...base,
      kind: 'connectors',
      name: base.id,
      description: '',
      transport: '',
      target: '',
      hasSecret: false,
      enabled: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

// ---------- 工具函数 ----------

function listDir(dir: string, directoriesOnly = false): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => (directoriesOnly ? entry.isDirectory() : entry.isFile()))
      .filter((entry) => !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

/** 复制到目标位置；目标已存在时先删再放。文件 toFile=true 表示目标是文件。 */
function copyReplacing(source: string, dest: string, recursive: boolean): void {
  if (resolve(source) === resolve(dest)) return
  const tmp = `${dest}.import-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  if (recursive) cpSync(source, tmp, { recursive: true })
  else copyFileSync(source, tmp)
  rmSync(dest, { recursive: true, force: true })
  renameSync(tmp, dest)
}

/**
 * 能力标识：总目录里的文件名 / 目录名。小写字母或数字开头，可含大小写字母、数字、- _ .，
 * 最长 64。技能的 name 里有空格或中文时折成 -，保证能当目录名、能写进 capabilities.json。
 */
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function assertId(id: string): string {
  const name = (id || '').trim()
  if (!idPattern.test(name)) throw new Error(`能力标识无效: ${name}`)
  return name
}

function sanitizeSkillId(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 64)
  if (!idPattern.test(cleaned)) throw new Error(`技能名称不能用作目录名: ${name}`)
  return cleaned
}

function kindLabel(kind: CapabilityKind): string {
  if (kind === 'tools') return '工具'
  if (kind === 'skills') return '技能'
  return '连接器'
}
