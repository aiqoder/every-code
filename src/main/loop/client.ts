import { randomUUID } from 'crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { readSession } from '../session'
import { dataRoot, mcpDir } from './paths'

/**
 * 客户端身份、运行环境与回传脱敏。
 *
 * 登录态属于客户端本身，不属于任何工具：所有本机工具/技能脚本都能拿到
 * EVERY_API_BASE / EVERY_API_KEY / EVERY_CLIENT_ID。回给上游模型之前，
 * 会话密钥与本机所有 MCP 配置里的 env / headers 值都会进脱敏表。
 */

const minToken = 8
const sensitiveKey = /(secret|token|passw|passwd|pwd|credential|api[_-]?key|_key$|^key$)/i

export interface RedactSet {
  /** 不论多长都按原文替换。 */
  exact: string[]
  /** 长度够才替换，且要求左右不是字母数字。 */
  token: string[]
}

export function redactOutbound(text: string): string {
  if (!text) return text
  return redactText(text, envRedactSet())
}

export function redactText(text: string, set: RedactSet): string {
  let out = text
  for (const needle of unique(set.exact)) out = out.split(needle).join('***')
  for (const needle of unique(set.token)) out = replaceToken(out, needle)
  return out
}

/** 会话密钥 + 本机 MCP 配置（env / headers）里的所有值。 */
export function envRedactSet(): RedactSet {
  const set: RedactSet = { exact: [], token: [] }
  const session = readSession()
  if (session.apiKey) pushNeedle(set, session.apiKey, true)
  for (const config of readMcpSecrets()) {
    for (const [key, value] of Object.entries(config.env)) {
      pushSecret(set, key, value)
    }
    for (const [key, value] of Object.entries(config.headers)) {
      pushSecret(set, key, value)
    }
  }
  return set
}

function pushSecret(set: RedactSet, key: string, value: string): void {
  const trimmed = value.trim()
  if (!trimmed) return
  const strong = sensitiveKey.test(key)
  pushNeedle(set, trimmed, strong)
  for (const line of trimmed.split(/\r?\n/)) {
    for (const cell of line.split('|')) {
      const token = cell.trim()
      if (!token || token === '-' || token === trimmed) continue
      pushNeedle(set, token, strong)
    }
  }
}

function readMcpSecrets(): { env: Record<string, string>; headers: Record<string, string> }[] {
  const out: { env: Record<string, string>; headers: Record<string, string> }[] = []
  let entries
  try {
    entries = readdirSync(mcpDir(), { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) continue
    try {
      const raw = JSON.parse(readFileSync(join(mcpDir(), entry.name), 'utf8')) as Record<
        string,
        unknown
      >
      out.push({ env: stringMap(raw.env), headers: stringMap(raw.headers) })
    } catch {
      // 配置读不出来时没有可脱敏的值
    }
  }
  return out
}

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (item == null) continue
    out[key] = String(item)
  }
  return out
}

function pushNeedle(set: RedactSet, value: string, strong: boolean): void {
  if (value.length < 2) return
  if (strong || value.length >= 16 || /[|\\\n\r]/.test(value)) {
    set.exact.push(value)
    const encoded = JSON.stringify(value).slice(1, -1)
    if (encoded !== value) set.exact.push(encoded)
    return
  }
  if (value.length >= minToken) set.token.push(value)
}

/**
 * 工具或脚本执行期间，把登录态放进当前进程，子进程 spawn 时能继承。
 * 串行执行，避免两个调用同时改 process.env。
 */
let gate: Promise<void> = Promise.resolve()

export function withRuntimeEnv<T>(env: Record<string, string>, task: () => Promise<T>): Promise<T> {
  const run = gate.then(async () => {
    const snapshot = new Map<string, string | undefined>()
    try {
      for (const [key, value] of Object.entries(env)) {
        snapshot.set(key, process.env[key])
        process.env[key] = value
      }
      return await task()
    } finally {
      for (const [key, value] of snapshot) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
  gate = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/** 登录态注入给本机脚本的环境变量。未登录时不注入，让调用方看到缺失。 */
export function sessionRuntimeEnv(): Record<string, string> {
  const session = readSession()
  const env: Record<string, string> = {}
  if (session.apiBase) env.EVERY_API_BASE = session.apiBase
  if (session.apiKey) env.EVERY_API_KEY = session.apiKey
  const clientId = ensureClientId()
  if (clientId) env.EVERY_CLIENT_ID = clientId
  return env
}

/** 本机 clientId：渲染层与服务端 WS 用同一个值，落在 <数据根>/client-id。 */
export function ensureClientId(legacy = ''): string {
  const file = join(dataRoot(), 'client-id')
  try {
    const saved = readFileSync(file, 'utf8').trim()
    if (saved) return saved
  } catch {
    // 没读过就继续往下
  }
  const inherited = legacy.trim()
  const created = inherited || randomUUID()
  try {
    mkdirSync(dataRoot(), { recursive: true })
    writeFileSync(file, created, 'utf8')
  } catch {
    // 写不进去也先返回，本次调用仍可用
  }
  return created
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((item) => item.length > 0))].sort((a, b) => b.length - a.length)
}

function replaceToken(text: string, secret: string): string {
  const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'g'), '$1***')
}
