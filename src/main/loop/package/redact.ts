import { resolve, sep } from 'path'
import { builtinPackages } from './builtin'
import { packagesRoot } from './paths'
import { findRecord, listRecords, packageEnv } from './store'

/**
 * 回给上游智能体之前，去掉本机配置里的原文。
 *
 * 宿主已经不认识哪一项是密码了，所以所有已保存的值都进脱敏表。键名像
 * 密码/令牌的那几项连短值也抹掉；其余按 token 边界替换，避免把输出里的
 * 普通数字抹掉。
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

/** 所有插件的所有配置值。同一份值只进一次表。 */
export function envRedactSet(): RedactSet {
  const set: RedactSet = { exact: [], token: [] }
  for (const record of listRecords()) {
    const env = packageEnv(record.id)
    for (const [key, value] of Object.entries(env)) {
      if (!value.trim()) continue
      const strong = sensitiveKey.test(key)
      pushNeedle(set, value, strong)
      for (const line of value.split(/\r?\n/)) {
        for (const cell of line.split('|')) {
          const trimmed = cell.trim()
          if (!trimmed || trimmed === '-') continue
          if (trimmed === value) continue
          pushNeedle(set, trimmed, strong)
        }
      }
    }
  }
  return set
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
 * 工具或脚本执行期间，把「这个插件」的配置放进当前进程，子进程 spawn 时能继承。
 *
 * 只注入调用方自己的那一份：任何一个插件的工具都拿不到别的插件的值。
 * 插件也不能读配置文件本身——路径不传给它，只有变量可用。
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

/** 技能目录落在某个已安装插件下时，返回该插件的配置值，供本机脚本使用。 */
export function envForSkillFolder(folder: string): Record<string, string> {
  const id = packageIdFromFolder(folder)
  if (!id) return {}
  return packageEnv(id)
}

function packageIdFromFolder(folder: string): string {
  const trimmed = folder.trim()
  if (!trimmed) return ''
  const abs = resolve(trimmed)
  const fromUser = idUnder(abs, resolve(packagesRoot()))
  if (fromUser) return fromUser
  // 内置包的技能目录在软件资源里，不在 packagesRoot 下
  for (const builtin of builtinPackages()) {
    if (isUnder(abs, resolve(builtin.root))) return builtin.id
  }
  return ''
}

function idUnder(folder: string, root: string): string {
  if (!isUnder(folder, root)) return ''
  const id = folder.slice(prefixOf(root).length).split(sep)[0] || ''
  if (!id || id.startsWith('.')) return ''
  return findRecord(id) ? id : ''
}

function isUnder(folder: string, root: string): boolean {
  const prefix = prefixOf(root)
  return folder === root || folder.startsWith(prefix)
}

function prefixOf(root: string): string {
  return root.endsWith(sep) ? root : root + sep
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((item) => item.length > 0))].sort((a, b) => b.length - a.length)
}

function replaceToken(text: string, secret: string): string {
  const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'g'), '$1***')
}
