import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { dataRoot } from './loop/package/paths'

/**
 * 登录态落盘。以前存渲染层 localStorage（Chromium 的 LevelDB），插件和脚本
 * 读不到、读到了也是二进制，只能让用户在「配置」界面再手填一遍接口地址和密钥。
 *
 * 现在放在数据根目录的 session.json：
 *   <数据根>/session.json   { apiBase, apiKey }
 *
 * 权限 600，只存本机；读取由主进程统一负责，渲染层通过 IPC 拿内存副本，
 * 包脚本则通过宿主注入的 EVERY_API_BASE / EVERY_API_KEY / EVERY_CLIENT_ID
 * 使用，不需要自己找文件。
 *
 * 与 env/ 的区别：env/ 是「每个插件自己的配置」，session 是「这台机器的登录态」，
 * 属于客户端本身，不属于任何插件。
 */

const basePattern = /^https?:\/\/[^\s]+$/i
const maxFieldChars = 16 * 1024

export interface Session {
  apiBase: string
  apiKey: string
}

const emptySession: Session = { apiBase: '', apiKey: '' }

export function sessionFile(): string {
  return join(dataRoot(), 'session.json')
}

/** 读取登录态。文件缺失或损坏时返回空值，调用方按「未登录」处理。 */
export function readSession(): Session {
  try {
    const raw = JSON.parse(readFileSync(sessionFile(), 'utf8')) as Record<string, unknown>
    return {
      apiBase: cleanBase(raw.apiBase),
      apiKey: cleanKey(raw.apiKey)
    }
  } catch {
    return { ...emptySession }
  }
}

/** 覆盖写入登录态。传空密钥等于登出，文件仍保留接口地址。 */
export function writeSession(input: { apiBase?: unknown; apiKey?: unknown }): Session {
  const next: Session = {
    apiBase: cleanBase(input?.apiBase),
    apiKey: cleanKey(input?.apiKey)
  }
  const file = sessionFile()
  mkdirSync(dataRoot(), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
  chmodSync(file, 0o600)
  return next
}

/** 登出：清掉密钥，保留接口地址（下次登录还要用）。 */
export function clearSessionKey(): Session {
  const current = readSession()
  return writeSession({ apiBase: current.apiBase, apiKey: '' })
}

/** 旧版本把登录态放在渲染层 localStorage，迁移完不再回读。 */
export function needsSessionMigration(): boolean {
  return !existsSync(sessionFile())
}

function cleanBase(value: unknown): string {
  const text = cleanKey(value)
  if (!text) return ''
  if (text.length > maxFieldChars) return ''
  return basePattern.test(text) ? text.replace(/\/+$/, '') : ''
}

function cleanKey(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\0/g, '').trim()
  return text.length > maxFieldChars ? '' : text
}
