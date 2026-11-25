import { createHash } from 'crypto'
import { createRequire } from 'module'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, mkdirSync, writeFileSync } from 'fs'
import { join, extname, resolve } from 'path'
import type { LoopPackage } from '../../../shared/loop'
import { assertJsToolFile } from '../tool/jsTool'
import { assertClientVersion, parseManifest } from './manifest'
import { readEnv } from './envFile'
import { agentDir, agentIdPattern, packageDir, packagesRoot } from './paths'
import {
  clearRecordEnv,
  findRecord,
  removeRecord,
  saveRecordEnv,
  setRecordRemoteId,
  upsertRecord
} from './store'
import { packageView } from './view'
import { assertPackageContent } from './verify'
import { extractPackage, readPackageZip, zipText } from './zip'
import { compareVersions } from './version'

/** 安装或升级 .cpk / .agent。reserved 是已占用的工具名，插件不能再用。 */
export function installPackageFile(
  filePath: string,
  reserved: Iterable<string>,
  source?: 'store' | 'local'
): LoopPackage {
  const target = resolve((filePath || '').trim())
  const ext = extname(target).toLowerCase()
  if (ext !== '.cpk' && ext !== '.agent') throw new Error('请选择 .cpk 或 .agent 插件')
  const files = readPackageZip(readFileSync(target))
  const manifest = parseManifest(zipText(files, 'manifest.yaml'))
  assertClientVersion(manifest.minClientVersion, clientVersion())
  // 与「打包输出」共用同一套内容检查：提示词、技能、配置界面。
  assertPackageContent(files, manifest)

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
    source: source ?? previous?.source ?? 'local',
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
  // 绑定清单与能力副本也在智能体目录里，卸载时一起清掉。
  if (agentIdPattern.test(trimmed)) rmSync(agentDir(trimmed), { recursive: true, force: true })
}

/** 从智能体商店安装：包内容先按服务端给的 sha256 校验，再走本地安装。 */
export function installStorePackage(data: Uint8Array, sha256: string, reserved: Iterable<string>): LoopPackage {
  const bytes = Buffer.from(data)
  if (!bytes.length) throw new Error('下载到的安装包是空的')
  const expected = (sha256 || '').trim().replace(/^sha256:/i, '').toLowerCase()
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (expected && actual !== expected) throw new Error('安装包校验失败，请重新下载')
  const tmp = join(packagesRoot(), `.store-${process.pid}-${Date.now()}.cpk`)
  mkdirSync(packagesRoot(), { recursive: true })
  writeFileSync(tmp, bytes)
  try {
    return installPackageFile(tmp, reserved, 'store')
  } finally {
    rmSync(tmp, { force: true })
  }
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
