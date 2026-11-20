import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { dataRoot } from './paths'

/**
 * 插件配置值。宿主只负责存和取，不再知道每项是什么含义。
 *
 * 存放位置刻意放在 ~/.every-buddy/env/ 下，不在插件目录里：插件里的 tools/*.js
 * 拿不到这个路径，也不该读它。开发者只能通过 ctx.env（或运行期注入的同名环境
 * 变量）取自己那份值。
 */

const idPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/
const keyPattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const maxKeys = 64
const maxValueChars = 16 * 1024
const maxTotalChars = 128 * 1024

export function envRoot(): string {
  const dir = join(dataRoot(), 'env')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function envFilePath(packageId: string): string {
  const id = packageId.trim()
  if (!idPattern.test(id)) throw new Error(`插件编号无效: ${packageId}`)
  return join(envRoot(), `${id}.json`)
}

/** 读取一个插件已保存的配置。文件缺失或损坏时返回空对象。 */
export function readEnv(packageId: string): Record<string, string> {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(envFilePath(packageId), 'utf8'))
  } catch {
    return {}
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!keyPattern.test(key)) continue
    if (typeof value !== 'string') continue
    env[key] = value
  }
  return env
}

/** 覆盖写入整份配置。仅本进程可写，权限收成 600。 */
export function writeEnv(packageId: string, values: Record<string, string>): void {
  const file = envFilePath(packageId)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(values, null, 2), { encoding: 'utf8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
  chmodSync(file, 0o600)
}

export function mergeEnv(
  packageId: string,
  values: Record<string, unknown>
): Record<string, string> {
  const next = { ...readEnv(packageId), ...cleanEnvValues(values) }
  writeEnv(packageId, next)
  return next
}

export function clearEnv(packageId: string): void {
  writeEnv(packageId, {})
}

/**
 * 只校验形状，不校验含义：键名必须是合法环境变量名，值必须是字符串。
 * 字段是否必填、是否保密，由插件自己的界面决定。
 */
export function cleanEnvValues(values: Record<string, unknown>): Record<string, string> {
  const next: Record<string, string> = {}
  let total = 0
  for (const [rawKey, rawValue] of Object.entries(values || {})) {
    const key = rawKey.trim()
    if (!keyPattern.test(key)) throw new Error(`配置项名称无效: ${rawKey}`)
    const value = rawValue == null ? '' : String(rawValue).replace(/\0/g, '')
    if (value.length > maxValueChars) throw new Error(`配置项 ${key} 超长`)
    total += value.length
    next[key] = value
  }
  if (Object.keys(next).length > maxKeys) throw new Error(`配置项不能超过 ${maxKeys} 个`)
  if (total > maxTotalChars) throw new Error('配置内容过大')
  return next
}

/** 老版本把值放在 packages/index.json 里，读到就搬过来。 */
export function migrateEnv(packageId: string, legacy: Record<string, string>): void {
  if (!idPattern.test(packageId)) return
  if (existsSync(envFilePath(packageId))) return
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(legacy || {})) {
    if (!keyPattern.test(key)) continue
    if (typeof value !== 'string') continue
    values[key] = value
  }
  if (Object.keys(values).length === 0) return
  writeEnv(packageId, values)
}

export function hasEnv(packageId: string): boolean {
  return Object.keys(readEnv(packageId)).length > 0
}
