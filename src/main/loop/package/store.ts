import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parseManifest, type Manifest } from './manifest'
import { builtinPackages, findBuiltinPackage } from './builtin'
import { clearEnv, hasEnv, mergeEnv, migrateEnv, readEnv } from './envFile'
import { packageDir, packagesRoot } from './paths'

export interface PackageRecord {
  id: string
  version: string
  remoteId: number | null
  installedAt: string
  updatedAt: string
  /** 随软件打包的内置包：不落安装目录，不能卸载或用安装包覆盖。 */
  builtin: boolean
}

/** 老索引里还带着 env，读一次就搬到 env 文件，之后索引里不再出现。 */
interface LegacyRecord extends Omit<PackageRecord, 'builtin'> {
  builtin?: boolean
  env?: Record<string, string>
}

interface IndexFile {
  packages: PackageRecord[]
}

function indexFile(): string {
  return join(packagesRoot(), 'index.json')
}

/** 已安装 + 内置的完整列表。内置包始终以软件自带版本为准。 */
export function listRecords(): PackageRecord[] {
  return mergeBuiltins(readIndex().packages)
}

export function findRecord(id: string): PackageRecord | undefined {
  return listRecords().find((item) => item.id === id)
}

/** 包所在目录：内置包读软件资源，用户包读 ~/.every-code/packages/<id>/<版本>。 */
export function recordRoot(record: PackageRecord): string {
  if (record.builtin) {
    const builtin = findBuiltinPackage(record.id)
    if (builtin) return builtin.root
  }
  return packageDir(record.id, record.version)
}

/**
 * 内置包只保留一条记录：索引里若有用户装过的同名包，沿用 installedAt，
 * 版本换成软件自带的版本。旧安装目录保留，不再用于加载。
 *
 * 内置智能体现在由服务端硬编码，客户端只留它的工具执行代码，不再同步成服务器
 * 智能体，所以 remoteId 一律清空。
 */
function mergeBuiltins(records: PackageRecord[]): PackageRecord[] {
  const builtins = builtinPackages()
  if (builtins.length === 0) return records
  const ids = new Set(builtins.map((item) => item.id))
  const kept = records.filter((item) => !ids.has(item.id))
  const byId = new Map(records.map((item) => [item.id, item]))
  for (const builtin of builtins) {
    const legacy = byId.get(builtin.id)
    kept.push({
      id: builtin.id,
      version: builtin.manifest.version,
      remoteId: null,
      installedAt: legacy?.installedAt || '',
      updatedAt: legacy?.updatedAt || '',
      builtin: true
    })
  }
  kept.sort((a, b) => a.id.localeCompare(b.id, 'zh'))
  return kept
}

/**
 * 启动时把同名用户包的索引提升为内置记录，并清掉旧的 remoteId。
 * 旧目录可能包含用户修改，不能在软件升级时自动删除；加载始终使用内置资源。
 */
export function migrateBuiltins(): void {
  const builtins = builtinPackages()
  if (builtins.length === 0) return
  const byId = new Map(builtins.map((item) => [item.id, item]))
  for (const item of readIndex().packages) {
    const builtin = byId.get(item.id)
    if (!builtin) continue
    if (
      item.builtin === true &&
      item.version === builtin.manifest.version &&
      item.remoteId === null
    ) {
      continue
    }
    upsertRecord({
      id: item.id,
      version: builtin.manifest.version,
      remoteId: null,
      installedAt: item.installedAt,
      updatedAt: item.updatedAt,
      builtin: true
    })
  }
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
    const builtin = (item as Partial<PackageRecord>).builtin === true
    packages.push({
      id: item.id,
      version: item.version,
      remoteId: item.remoteId ?? null,
      installedAt: typeof item.installedAt === 'string' ? item.installedAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      builtin
    })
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
