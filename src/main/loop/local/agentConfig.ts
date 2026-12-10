/**
 * 安装包的配置值（包自带 ui/index.html 里写的那份）。
 *
 * 宿主只负责存取，不知道每项是什么含义。存放位置刻意放在
 * `<数据根>/agent-config/<包id>.json`，不在包目录里：包内 tools/*.js 只能通过
 * ctx.env 拿到自己那份，读不到别的包，也读不到整份文件。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { dataRoot } from '../paths'

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const MAX_KEYS = 64
const MAX_VALUE_CHARS = 16 * 1024
const MAX_TOTAL_CHARS = 128 * 1024

function configDir(): string {
  const dir = join(dataRoot(), 'agent-config')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function agentConfigPath(id: string): string {
  const trimmed = (id || '').trim()
  if (!ID_PATTERN.test(trimmed)) throw new Error(`安装包编号无效: ${id}`)
  return join(configDir(), `${trimmed}.json`)
}

/** 读取一个包保存的配置；文件缺失或损坏时返回空对象。 */
export function readAgentConfig(id: string): Record<string, string> {
  const values = readFile(agentConfigPath(id))
  if (Object.keys(values).length > 0) return values
  // 旧版本把值放在 <数据根>/env/<id>.json，读到就搬过来。
  const legacy = readFile(join(dataRoot(), 'env', `${id}.json`))
  if (Object.keys(legacy).length === 0) return {}
  try {
    writeAgentConfig(id, legacy)
  } catch {
    // 迁移失败不影响读取，下次再说。
  }
  return legacy
}

/** 合并保存，返回合并后的整份配置。 */
export function mergeAgentConfig(id: string, values: Record<string, unknown>): Record<string, string> {
  const next = { ...readAgentConfig(id), ...cleanValues(values) }
  assertLimits(next)
  writeAgentConfig(id, next)
  return next
}

export function clearAgentConfig(id: string): Record<string, string> {
  writeAgentConfig(id, {})
  return {}
}

/**
 * 卸载包时删掉整份配置：里面可能有用户填的 Key，清空成 {} 仍会把文件留在磁盘上。
 * 旧位置的 env/<id>.json 一并回收，避免迁移过一次的旧值残留。
 */
export function removeAgentConfig(id: string): void {
  rmSync(agentConfigPath(id), { force: true })
  rmSync(join(dataRoot(), 'env', `${id}.json`), { force: true })
}

export function hasAgentConfig(id: string): boolean {
  return Object.keys(readAgentConfig(id)).length > 0
}

function cleanValues(values: Record<string, unknown>): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(values || {})) {
    const key = rawKey.trim()
    if (!KEY_PATTERN.test(key)) throw new Error(`配置项名称无效: ${rawKey}`)
    const value = rawValue == null ? '' : String(rawValue).replace(/\0/g, '')
    if (value.length > MAX_VALUE_CHARS) throw new Error(`配置项 ${key} 超长`)
    next[key] = value
  }
  return next
}

function assertLimits(values: Record<string, string>): void {
  const keys = Object.keys(values)
  if (keys.length > MAX_KEYS) throw new Error(`配置项不能超过 ${MAX_KEYS} 个`)
  const total = keys.reduce((sum, key) => sum + values[key].length, 0)
  if (total > MAX_TOTAL_CHARS) throw new Error('配置内容过大')
}

function readFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {}
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!KEY_PATTERN.test(key)) continue
    if (typeof value !== 'string') continue
    values[key] = value
  }
  return values
}

/** 覆盖写入整份配置，权限 600；先写临时文件再改名，避免写一半留下坏文件。 */
function writeAgentConfig(id: string, values: Record<string, string>): void {
  const file = agentConfigPath(id)
  const tmp = `${file}.${process.pid}.tmp`
  mkdirSync(configDir(), { recursive: true })
  writeFileSync(tmp, JSON.stringify(values, null, 2), { encoding: 'utf8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
  chmodSync(file, 0o600)
}
