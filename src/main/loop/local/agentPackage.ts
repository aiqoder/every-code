/**
 * 智能体安装包（.cpk / .agent，本质是 zip）的安装与卸载。
 *
 * 落盘位置就是老插件包的目录：`<数据根>/packages/<包id>/<版本>/`，包里的
 * manifest.yaml、prompt.md、icon.png、skills/、tools/、ui/ 原样保留。
 * 没有注册表文件——装了什么、哪个版本生效、带没带配置界面，全部由目录推出来，
 * 所以用户手工放进来的包、旧版本装的包都能直接被识别。
 *
 * 技能和工具不复制到 <数据根>/skills、<数据根>/tools：包目录是唯一来源，
 * 卸载/升级只动这个目录，不会留下孤儿文件，也不会覆盖用户自己的同名条目。
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { basename, dirname, join, resolve, sep } from 'path'
import { parse as parseYaml } from 'yaml'
import { removeAgentConfig } from './agentConfig'
import type { AgentPackageIcon } from '../../../shared/local'
import type {
  AgentPackageInstallResult,
  AgentPackageSkill,
  AgentPackageTool,
  InstalledAgentPackage
} from '../../../shared/local'
import { toolsDir } from '../paths'
import {
  dirTime,
  packageDir,
  packageIdOfPath,
  packageUiDir,
  packageVersions,
  packagesRoot
} from './packagePaths'
import { describeToolFile } from '../tool/jsTool'
import { readZip, type ZipEntry } from './zip'

const MAX_PACKAGE_BYTES = 32 * 1024 * 1024
const MAX_ICON_BYTES = 512 * 1024
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/

interface Manifest {
  id: string
  name: string
  description: string
  version: string
  author: string
  avatar: string
}

/** 从磁盘上的包文件安装。 */
export function installAgentPackageFromFile(file: string): AgentPackageInstallResult {
  const info = statSync(file)
  if (info.size > MAX_PACKAGE_BYTES) {
    throw new Error(`安装包超过 ${Math.round(MAX_PACKAGE_BYTES / 1024 / 1024)}MB`)
  }
  return installAgentPackage(readFileSync(file), basename(file))
}

/** 从字节安装；source 只用于回显来源文件名。 */
export function installAgentPackage(buffer: Buffer, source: string): AgentPackageInstallResult {
  const entries = readZip(buffer)
  const { root, manifest, warnings } = parsePackage(entries)
  if (!VERSION_PATTERN.test(manifest.version)) {
    throw new Error(`manifest.version 不合法：${manifest.version}`)
  }

  const idDir = resolve(packagesRoot(), manifest.id)
  const target = join(idDir, manifest.version)
  const staging = join(packagesRoot(), `.staging-${process.pid}-${Date.now()}`)
  let backup = ''

  try {
    // 整包原样落地：包内自带的脚本、二进制、界面资源都保留，不做裁剪。
    for (const entry of entries) {
      if (!entry.name.startsWith(root)) continue
      const relative = entry.name.slice(root.length)
      if (!relative || relative.endsWith('/')) continue
      writeStaged(join(staging, relative), entry.data)
    }

    // 工具会在扫描时被 require，这里提前加载一次，装不上就当场拒绝而不是拖到运行时。
    const toolResults: AgentPackageTool[] = []
    for (const origin of toolFiles(join(staging, 'tools'))) {
      const described = describeToolFile(join(staging, 'tools', origin))
      assertToolNameFree(manifest.id, described.name)
      toolResults.push({
        file: origin,
        origin,
        name: described.name,
        description: described.description
      })
    }
    for (const file of toolFiles(toolsDir())) {
      assertToolNameFree(manifest.id, describeToolFile(join(toolsDir(), file)).name)
    }

    mkdirSync(idDir, { recursive: true })
    if (existsSync(target)) {
      backup = join(idDir, `.bak-${Date.now()}`)
      renameSync(target, backup)
    }
    renameSync(staging, target)
  } catch (err) {
    // 失败要退回到安装前的状态：新目录撤掉，旧版本放回去。
    rmSync(target, { recursive: true, force: true })
    if (backup && existsSync(backup)) {
      try {
        renameSync(backup, target)
      } catch {
        // 放不回去时留一份 .bak，至少不丢文件
      }
    }
    if (existsSync(idDir) && isDirEmpty(idDir)) rmSync(idDir, { recursive: true, force: true })
    throw err
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }

  if (backup) rmSync(backup, { recursive: true, force: true })
  // 同一个包只保留最新版本，旧版本的技能/工具跟着目录一起消失。
  for (const version of packageVersions(manifest.id)) {
    if (version === manifest.version) continue
    rmSync(join(idDir, version), { recursive: true, force: true })
  }

  const skills = skillResultsOf(target)
  return { ...describePackageDir(target, skills), source, warnings }
}

/** 读一个包目录，拼出对外的安装信息。 */
function describePackageDir(dir: string, knownSkills?: AgentPackageSkill[]): InstalledAgentPackage {
  const manifest = readManifest(readFileSync(join(dir, 'manifest.yaml'), 'utf8'))
  const promptFile = join(dir, 'prompt.md')
  const prompt = existsSync(promptFile) ? readFileSync(promptFile, 'utf8') : ''
  const skills: AgentPackageSkill[] = knownSkills ?? skillResultsOf(dir)
  const tools: AgentPackageTool[] = toolFiles(join(dir, 'tools')).map((origin) => {
    let name = origin.replace(/\.js$/i, '')
    let description = ''
    try {
      const described = describeToolFile(join(dir, 'tools', origin))
      name = described.name
      description = described.description
    } catch {
      // 工具还没写完也照样列出来，错误在能力中心里按条目提示
    }
    return { file: origin, origin, name, description }
  })
  const hasUi = existsSync(join(dir, 'ui', 'index.html'))
  const time = dirTime(dir)
  return {
    id: manifest.id,
    dir,
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    author: manifest.author,
    systemPrompt: prompt || `${manifest.name}\n\n${manifest.description}`.trim(),
    avatar: manifest.avatar,
    skills,
    tools,
    hasUi,
    installedAt: time.createdAt,
    updatedAt: time.modifiedAt
  }
}

/** 包内技能：根目录必须有 SKILL.md。 */
function skillResultsOf(dir: string, declared: readonly string[] = []): AgentPackageSkill[] {
  const found = subdirs(join(dir, 'skills')).filter((name) =>
    existsSync(join(dir, 'skills', name, 'SKILL.md'))
  )
  // manifest 里列了但目录不在的，不再编出来；以磁盘为准。
  const names = [...new Set([...declared.filter((name) => found.includes(name)), ...found])]
  return names.map((origin) => {
    let name = origin
    let description = ''
    try {
      const meta = readSkillMeta(join(dir, 'skills', origin, 'SKILL.md'))
      name = meta.name || origin
      description = meta.description
    } catch {
      // 技能文件坏了不影响整包展示，名称退回目录名
    }
    return { dir: origin, origin, name, description }
  })
}

function packageIds(): string[] {
  try {
    return readdirSync(packagesRoot(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

export function listAgentPackages(): InstalledAgentPackage[] {
  const ids = packageIds()
  const items: InstalledAgentPackage[] = []
  for (const id of ids.sort()) {
    const dir = packageDir(id)
    if (!dir) continue
    try {
      items.push(describePackageDir(dir))
    } catch {
      // manifest 坏掉的目录不当成安装包
    }
  }
  return items
}

export function getAgentPackage(id: string): InstalledAgentPackage | null {
  const dir = packageDirOf(id)
  if (!dir) return null
  try {
    return describePackageDir(dir)
  } catch {
    return null
  }
}

/** 按工具脚本路径反查所属安装包：执行时用它决定注入哪份配置。 */
export function agentPackageOfTool(folder: string): InstalledAgentPackage | null {
  const id = packageIdOfPath(folder)
  return id ? getAgentPackage(id) : null
}

/** 卸载：删整个包目录（所有版本）与它自己的配置。 */
export function uninstallAgentPackage(id: string): InstalledAgentPackage {
  const record = getAgentPackage(id)
  if (!record) throw new Error(`没有找到安装记录：${id}`)
  const idDir = resolve(packagesRoot(), record.id)
  if (isUnder(idDir, packagesRoot())) rmSync(idDir, { recursive: true, force: true })
  // 配置里可能有用户填的密钥，卸载就整份删掉，不留空壳。
  removeAgentConfig(record.id)
  return record
}

/**
 * 读安装包自带的 icon.png。
 * 图像要传到服务端当智能体头像，所以返回 data URL：渲染层不用碰文件系统。
 */
export function readPackageIcon(id: string): AgentPackageIcon | null {
  const dir = packageDirOf(id)
  if (!dir) return null
  const file = join(dir, 'icon.png')
  if (!existsSync(file)) return null
  const data = readFileSync(file)
  if (data.length === 0 || data.length > MAX_ICON_BYTES) return null
  return { dataUrl: `data:image/png;base64,${data.toString('base64')}`, mime: 'image/png' }
}

export { packageUiDir, packageVersions }

/** 包 id → 生效目录；id 非法或没装时返回空串。 */
function packageDirOf(id: string): string {
  try {
    return packageDir(String(id || '').trim())
  } catch {
    return ''
  }
}

/** 目录下的 .js 文件（只认一层）。 */
function toolFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.js$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

function subdirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** 工具名在别的包或用户工具里已经存在时拒绝安装：服务端工具库按名字存，重名会互相覆盖。 */
function assertToolNameFree(packageId: string, name: string): void {
  for (const other of listAgentPackages()) {
    if (other.id === packageId) continue
    if (other.tools.some((tool) => tool.name === name)) {
      throw new Error(`工具名「${name}」已被安装包「${other.id}」占用`)
    }
  }
  for (const file of toolFiles(toolsDir())) {
    let taken: string
    try {
      taken = describeToolFile(join(toolsDir(), file)).name
    } catch {
      continue
    }
    if (taken === name) throw new Error(`工具名「${name}」已被本机工具 ${file} 占用`)
  }
}

function parsePackage(entries: ZipEntry[]): {
  root: string
  manifest: Manifest
  warnings: string[]
} {
  const manifestEntry =
    entries.find((entry) => entry.name === 'manifest.yaml') ||
    entries.find((entry) => entry.name === 'manifest.yml') ||
    entries.find((entry) => /^[^/]+\/manifest\.ya?ml$/.test(entry.name))
  if (!manifestEntry) throw new Error('包里没有 manifest.yaml')
  const root = manifestEntry.name.slice(0, manifestEntry.name.lastIndexOf('/') + 1)
  const manifest = readManifest(manifestEntry.data.toString('utf8'))

  const promptEntry = entries.find((entry) => entry.name === `${root}prompt.md`)
  const iconEntry = entries.find((entry) => entry.name === `${root}icon.png`)
  const warnings: string[] = []
  if (!promptEntry) warnings.push('包里没有 prompt.md，系统提示词用名称和描述拼了一个')
  if (iconEntry && iconEntry.data.length > MAX_ICON_BYTES) {
    warnings.push('icon.png 超过 512KB，已忽略')
  }

  const skillDirs = new Set<string>()
  for (const entry of entries) {
    if (!entry.name.startsWith(`${root}skills/`)) continue
    const rest = entry.name.slice(`${root}skills/`.length)
    const segments = rest.split('/')
    if (segments.length < 2 || !segments[0]) continue
    if (segments[segments.length - 1] !== 'SKILL.md') continue
    skillDirs.add(segments[0])
  }
  const toolEntries = entries.filter((entry) => {
    if (!entry.name.startsWith(`${root}tools/`)) return false
    const rest = entry.name.slice(`${root}tools/`.length)
    return Boolean(rest) && !rest.includes('/') && /\.js$/i.test(rest)
  })
  const hasUi = entries.some((entry) => entry.name === `${root}ui/index.html`)
  if (!skillDirs.size && !toolEntries.length && !promptEntry && !hasUi) {
    throw new Error('包里没有技能、工具、提示词或配置界面')
  }
  const verbose = entries.filter((entry) => entry.name.endsWith('/')).length
  if (verbose > 0) warnings.push(`忽略了 ${verbose} 条目录记录`)

  return { root, manifest, warnings }
}

function readManifest(text: string): Manifest {
  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch (err) {
    throw new Error('manifest.yaml 不是有效的 YAML', { cause: err })
  }
  if (!raw || typeof raw !== 'object') throw new Error('manifest.yaml 内容为空')
  const record = raw as Record<string, unknown>
  const id = textOf(record.id)
  if (!ID_PATTERN.test(id)) {
    throw new Error(`manifest.id 不合法：${id || '（空）'}（小写字母数字，可用 . _ -）`)
  }
  const name = textOf(record.name) || id
  const version = textOf(record.version) || '0.0.0'
  const avatar = textOf(record.avatar)
  return {
    id,
    name,
    description: textOf(record.description),
    version,
    author: textOf(record.author),
    // 头像有 1024 字符的存储上限，只接受短表情；图片用包里的 icon.png。
    avatar: avatar && [...avatar].length <= 4 ? avatar : ''
  }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readSkillMeta(file: string): { name: string; description: string } {
  if (!existsSync(file)) throw new Error(`技能缺少 SKILL.md：${file}`)
  const text = readFileSync(file, 'utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) return { name: basename(dirname(file)), description: '' }
  try {
    const data = parseYaml(match[1])
    if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>
      return { name: textOf(record.name), description: textOf(record.description) }
    }
  } catch {
    // frontmatter 坏了不影响安装，名称回退到目录名。
  }
  return { name: basename(dirname(file)), description: '' }
}

function writeStaged(file: string, data: Buffer): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}

function isDirEmpty(dir: string): boolean {
  try {
    return readdirSync(dir).length === 0
  } catch {
    return false
  }
}

function isUnder(file: string, root: string): boolean {
  const normalize = (value: string): string =>
    process.platform === 'win32' ? value.toLowerCase() : value
  const target = normalize(file)
  const base = normalize(root)
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
}
