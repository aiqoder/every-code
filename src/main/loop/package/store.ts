import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parseManifest, type Manifest } from './manifest'
import { clearEnv, hasEnv, mergeEnv, migrateEnv, readEnv } from './envFile'
import { packageDir, packagesRoot } from './paths'

export interface PackageRecord {
  id: string
  version: string
  remoteId: number | null
  installedAt: string
  updatedAt: string
  /**
   * 用户在客户端勾选的服务端预定义工具，覆盖 manifest 的声明。
   * undefined = 没改过，沿用 manifest（manifest 也没写就交服务端默认名单）；
   * [] = 用户明确表示一个都不装。
   */
  predefinedTools?: string[]
}

/** 老索引里还带着 env 和 builtin，读一次就搬到 env 文件，之后索引里不再出现。 */
interface LegacyRecord extends PackageRecord {
  builtin?: boolean
  env?: Record<string, string>
}

interface IndexFile {
  packages: PackageRecord[]
}

function indexFile(): string {
  return join(packagesRoot(), 'index.json')
}

/** 本机已安装的插件包列表。 */
export function listRecords(): PackageRecord[] {
  return readIndex().packages
}

export function findRecord(id: string): PackageRecord | undefined {
  return listRecords().find((item) => item.id === id)
}

/** 包所在目录：~/.every-buddy/packages/<id>/<版本>。 */
export function recordRoot(record: PackageRecord): string {
  return packageDir(record.id, record.version)
}

export function readInstalledManifest(record: PackageRecord): Manifest {
  const file = join(recordRoot(record), 'manifest.yaml')
  return parseManifest(readFileSync(file, 'utf8'))
}

export function upsertRecord(record: PackageRecord): void {
  const index = readIndex()
  const next = index.packages.filter((item) => item.id !== record.id)
  next.push(record)
  next.sort((a, b) => a.id.localeCompare(b.id, 'zh'))
  writeIndex({ packages: next })
}

export function removeRecord(id: string): PackageRecord | undefined {
  const index = readIndex()
  const found = index.packages.find((item) => item.id === id)
  writeIndex({ packages: index.packages.filter((item) => item.id !== id) })
  return found
}

/** 合并保存：只覆盖传进来的键，其余保留。 */
export function saveRecordEnv(id: string, values: Record<string, unknown>): PackageRecord {
  const record = findRecord(id)
  if (!record) throw new Error('插件未安装')
  mergeEnv(record.id, values)
  const next = { ...record, updatedAt: new Date().toISOString() }
  upsertRecord(next)
  return next
}

export function clearRecordEnv(id: string): PackageRecord {
  const record = findRecord(id)
  if (!record) throw new Error('插件未安装')
  clearEnv(record.id)
  const next = { ...record, updatedAt: new Date().toISOString() }
  upsertRecord(next)
  return next
}

/**
 * 保存用户勾选的预定义工具。传 undefined 表示恢复成「按 manifest / 服务端默认」。
 * 空数组要原样存下来，它和 undefined 语义不同。
 */
export function setRecordPredefinedTools(id: string, names?: string[]): PackageRecord {
  const record = findRecord(id)
  if (!record) throw new Error('插件未安装')
  const next: PackageRecord = { ...record, updatedAt: new Date().toISOString() }
  if (names === undefined) {
    delete next.predefinedTools
  } else {
    const seen = new Set<string>()
    next.predefinedTools = names
      .map((name) => String(name ?? '').trim())
      .filter((name) => {
        const key = name.toLowerCase()
        if (!name || seen.has(key)) return false
        seen.add(key)
        return true
      })
  }
  upsertRecord(next)
  return next
}

export function setRecordRemoteId(id: string, remoteId: number): PackageRecord {
  const record = findRecord(id)
  if (!record) throw new Error('插件未安装')
  if (!Number.isInteger(remoteId) || remoteId <= 0) throw new Error('智能体编号无效')
  const next = { ...record, remoteId, updatedAt: new Date().toISOString() }
  upsertRecord(next)
  return next
}

/** 只给主进程用：工具注入、脚本注入、脱敏。 */
export function packageEnv(packageId: string): Record<string, string> {
  if (!findRecord(packageId)) return {}
  return readEnv(packageId)
}

export function packageEnvConfigured(packageId: string): boolean {
  return hasEnv(packageId)
}

function readIndex(): IndexFile {
  const raw = readRawPackages()
  const packages: PackageRecord[] = []
  let migrated = false
  for (const item of raw) {
    if (!isRecord(item)) continue
    const legacy = (item as LegacyRecord).env
    if (legacy && typeof legacy === 'object') {
      try {
        migrateEnv(item.id, legacy)
      } catch {
        // 迁移失败不挡启动，值仍留在索引里
      }
      migrated = true
    }
    const record: PackageRecord = {
      id: item.id,
      version: item.version,
      remoteId: item.remoteId ?? null,
      installedAt: typeof item.installedAt === 'string' ? item.installedAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : ''
    }
    // 选装名单要区分「没存过」和「存了空数组」，所以只在字段真实存在时带上。
    const picked = (item as PackageRecord).predefinedTools
    if (Array.isArray(picked)) {
      record.predefinedTools = picked.filter((name): name is string => typeof name === 'string')
    }
    packages.push(record)
  }
  if (migrated) {
    try {
      writeIndex({ packages })
    } catch {
      // 索引只读时忽略，下次再迁
    }
  }
  return { packages }
}

function readRawPackages(): unknown[] {
  try {
    const parsed = JSON.parse(readFileSync(indexFile(), 'utf8')) as { packages?: unknown }
    return Array.isArray(parsed?.packages) ? parsed.packages : []
  } catch {
    return []
  }
}

function writeIndex(index: IndexFile): void {
  const file = indexFile()
  const tmp = `${file}.${process.pid}.tmp`
  mkdirSync(packagesRoot(), { recursive: true })
  writeFileSync(tmp, JSON.stringify(index, null, 2), 'utf8')
  renameSync(tmp, file)
}

function isRecord(value: unknown): value is PackageRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<PackageRecord>
  return typeof record.id === 'string' && typeof record.version === 'string'
}
