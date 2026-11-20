import { createRequire } from 'module'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, mkdirSync } from 'fs'
import { join, extname, resolve } from 'path'
import type { LoopPackage } from '../../../shared/loop'
import { assertJsToolFile } from '../tool/jsTool'
import { assertClientVersion, parseManifest, PROMPT_FILE, type Manifest } from './manifest'
import { readEnv } from './envFile'
import { packageDir, packagesRoot } from './paths'
import {
  clearRecordEnv,
  findRecord,
  removeRecord,
  saveRecordEnv,
  setRecordPredefinedTools,
  setRecordRemoteId,
  upsertRecord
} from './store'
import { packageView } from './view'
import { extractPackage, readPackageZip, zipText } from './zip'
import { compareVersions } from './version'

const maxUiBytes = 8 * 1024 * 1024
const uiTypes = new Set([
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'json',
  'map',
  'txt',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'wasm'
])

/** 安装或升级 .cpk / .agent。reserved 是已占用的工具名，插件不能再用。 */
export function installPackageFile(filePath: string, reserved: Iterable<string>): LoopPackage {
  const target = resolve((filePath || '').trim())
  const ext = extname(target).toLowerCase()
  if (ext !== '.cpk' && ext !== '.agent') throw new Error('请选择 .cpk 或 .agent 插件')
  const files = readPackageZip(readFileSync(target))
  const manifest = parseManifest(zipText(files, 'manifest.yaml'))
  assertClientVersion(manifest.minClientVersion, clientVersion())
  if (!files.has(PROMPT_FILE)) {
    throw new Error(`包内缺少系统提示词文件: ${PROMPT_FILE}`)
  }
  assertSkills(files, manifest)
  assertToolPaths()
  assertUi(files)

  const previous = findRecord(manifest.id)
  if (previous && compareVersions(manifest.version, previous.version) < 0) {
    throw new Error(`已安装更高版本 ${previous.version}，不允许回退到 ${manifest.version}`)
  }

  const dest = packageDir(manifest.id, manifest.version)
  const tmp = join(packagesRoot(), `.extract-${manifest.id}-${process.pid}`)
  rmSync(tmp, { recursive: true, force: true })
  try {
    extractPackage(files, tmp)
    assertToolModules(join(tmp, 'tools'), new Set(reserved))
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(join(packagesRoot(), manifest.id), { recursive: true })
    renameSync(tmp, dest)
    removeOtherVersions(manifest.id, manifest.version)
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    throw err
  }

  const now = new Date().toISOString()
  upsertRecord({
    id: manifest.id,
    version: manifest.version,
    remoteId: previous?.remoteId ?? null,
    installedAt: previous?.installedAt || now,
    updatedAt: now
  })
  const view = packageView(manifest.id)
  if (!view) throw new Error('安装后没有读到插件')
  return view
}

export function uninstallInstalledPackage(id: string): void {
  const trimmed = id.trim()
  const record = findRecord(trimmed)
  if (!record) throw new Error('插件未安装')
  removeRecord(trimmed)
  rmSync(join(packagesRoot(), trimmed), { recursive: true, force: true })
}

/** 配置界面的插件读自己的值。除了这个入口，宿主不会把明文下发到渲染进程。 */
export function installedEnv(id: string): Record<string, string> {
  const record = findRecord(id.trim())
  if (!record) throw new Error('插件未安装')
  return readEnv(record.id)
}

export function saveInstalledEnv(id: string, values: Record<string, unknown>): LoopPackage {
  const record = saveRecordEnv(id.trim(), values || {})
  const view = packageView(record.id)
  if (!view) throw new Error('插件未安装')
  return view
}

export function clearInstalledEnv(id: string): LoopPackage {
  const record = clearRecordEnv(id.trim())
  const view = packageView(record.id)
  if (!view) throw new Error('插件未安装')
  return view
}

export function setInstalledRemoteId(id: string, remoteId: number): LoopPackage {
  const record = setRecordRemoteId(id.trim(), remoteId)
  const view = packageView(record.id)
  if (!view) throw new Error('插件未安装')
  return view
}

/** 保存选装的服务端预定义工具。names 为 undefined 表示恢复默认。 */
export function setInstalledPredefinedTools(id: string, names?: string[]): LoopPackage {
  const record = setRecordPredefinedTools(id.trim(), names)
  const view = packageView(record.id)
  if (!view) throw new Error('插件未安装')
  return view
}

function assertSkills(files: Map<string, Uint8Array>, manifest: Manifest): void {
  const declared = manifest.skills.length > 0 ? manifest.skills : discoveredSkills(files)
  for (const name of declared) {
    if (!files.has(`skills/${name}/SKILL.md`)) throw new Error(`技能 ${name} 缺少 SKILL.md`)
  }
}

function discoveredSkills(files: Map<string, Uint8Array>): string[] {
  const found = new Set<string>()
  for (const name of files.keys()) {
    if (!name.startsWith('skills/')) continue
    const rest = name.slice('skills/'.length)
    const slash = rest.indexOf('/')
    if (slash > 0) found.add(rest.slice(0, slash))
  }
  return [...found]
}

function assertToolPaths(): void {
  // tools/ 下只识别根目录的 .js 工具文件，子目录（如 tools/lib/）与非 .js 文件一律忽略。
}

/**
 * 配置界面约定：包内 ui/index.html 是入口，其余文件都是它引用的静态资源。
 * 只允许相对路径，宿主通过 ecpkg:// 协议按需读取，不执行任何包内代码在主进程。
 */
function assertUi(files: Map<string, Uint8Array>): void {
  let total = 0
  let hasUi = false
  for (const [name, bytes] of files) {
    if (name !== 'ui' && !name.startsWith('ui/')) continue
    hasUi = true
    total += bytes.byteLength
    if (name.endsWith('/')) continue
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    if (name.lastIndexOf('.') <= name.lastIndexOf('/')) {
      throw new Error(`ui 目录里不能有没后缀的文件: ${name}`)
    }
    if (!uiTypes.has(ext)) throw new Error(`ui 目录不支持 .${ext} 文件: ${name}`)
  }
  if (!hasUi) return
  if (total > maxUiBytes) throw new Error('ui 目录超过 8MB')
  if (!files.has('ui/index.html')) throw new Error('包内有 ui 目录时必须提供 ui/index.html')
}

function assertToolModules(dir: string, reserved: Set<string>): void {
  if (!existsSync(dir)) return
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'zh')
  )
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue
    const name = assertJsToolFile(join(dir, entry.name), reserved)
    if (name === null) continue
    reserved.add(name)
  }
}

function removeOtherVersions(id: string, version: string): void {
  const root = join(packagesRoot(), id)
  for (const name of readdirSync(root)) {
    if (name === version || name.startsWith('.')) continue
    rmSync(join(root, name), { recursive: true, force: true })
  }
}

const localRequire = createRequire(import.meta.url)

function clientVersion(): string {
  try {
    const electron = localRequire('electron') as {
      app?: { getVersion?: () => string }
    }
    const version = electron.app?.getVersion?.()
    if (version && version !== '0.0.0') return version
  } catch {
    // 单测不在 Electron 进程里
  }
  try {
    const parsed = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      version?: string
    }
    if (parsed.version) return parsed.version
  } catch {
    // 用兜底版本
  }
  return '1.0.0'
}
