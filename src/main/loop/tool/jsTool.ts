import { createRequire } from 'module'
import { readdirSync, statSync } from 'fs'
import { join } from 'path'
import { userToolsDir } from '../package/paths'
import { withRuntimeEnv } from '../package/redact'
import { findRecord, listRecords, packageEnv, recordRoot } from '../package/store'
import { builtinTools } from './builtin'
import type { JsToolParam, ToolRunContext, ToolSource } from './types'

/**
 * 工具分两路：内置工具在主进程里静态注册（见 ./builtin），用户和插件工具按下面的
 * .js 格式（CommonJS，一个文件一个工具）在运行期从磁盘加载：
 *
 * module.exports = {
 *   name: 'echo',
 *   description: '回显文本',
 *   parameters: [
 *     { name: 'text', type: 'string', description: '要回显的内容', required: true }
 *   ],
 *   async run(args, ctx) {
 *     return String(args.text ?? '')
 *   }
 * }
 *
 * name：小写字母开头，只含小写字母、数字、下划线，最长 64。
 * parameters.type：string | number | integer | boolean。
 * ctx.workspace / ctx.env / ctx.agentId / ctx.packageDir。
 * ctx.env 只含本插件自己的配置值，别的插件看不到。工具不该去读配置文件本身，
 * 宿主也不会把配置文件的路径交给它。
 * run 必须返回字符串，超时 150 秒。
 */

const localRequire = createRequire(import.meta.url)
const toolNamePattern = /^[a-z][a-z0-9_]{0,63}$/
const paramNamePattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const paramTypes = new Set(['string', 'number', 'integer', 'boolean'])
const reservedNames = new Set(['skill_call', 'skill_runner', 'askquestion', 'todowriter', 'task'])
const runTimeoutMs = 150_000
const maxResult = 100_000
const maxFileBytes = 1024 * 1024

export interface JsTool {
  name: string
  description: string
  parameters: JsToolParam[]
  /** builtin 来自主进程内置注册表，用户和插件都不能用同名工具替换。 */
  source: ToolSource
  packageId: string
  packageDir: string
  /** 内置工具记作 builtin:<name>，其余是磁盘上的文件路径。 */
  file: string
  run: (args: Record<string, unknown>, ctx: ToolRunContext) => Promise<unknown>
}

interface CacheEntry {
  mtimeMs: number
  tool: JsTool
}

export interface JsToolScan {
  tools: JsTool[]
  notes: string[]
}

const cache = new Map<string, CacheEntry>()

/** 安装前校验单个工具文件。非工具 .js（缺 name/description）返回 null 并忽略。不保留模块缓存。 */
export function assertJsToolFile(file: string, taken: Set<string>): string | null {
  const tool = readToolModule(file, { source: 'package', packageId: '', packageDir: '' })
  if (!tool) return null
  if (taken.has(tool.name) || reservedNames.has(tool.name)) {
    throw new Error(`工具名称已被占用: ${tool.name}`)
  }
  forget(file)
  return tool.name
}

export function inspectJsTools(): JsToolScan {
  const notes: string[] = []
  const tools: JsTool[] = []
  const seen = new Map<string, string>()
  const live = new Set<string>()
  // 内置工具先占住名字：用户和插件包里的同名文件只会被忽略并记一条 note。
  for (const def of builtinTools) {
    tools.push({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      source: 'builtin',
      packageId: '',
      packageDir: '',
      file: `builtin:${def.name}`,
      run: async (args, ctx) => def.run(args, ctx)
    })
    seen.set(def.name, '内置工具')
  }
  for (const source of sources()) {
    let entries
    try {
      entries = readdirSync(source.dir, { withFileTypes: true })
    } catch {
      continue
    }
    const names = entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'zh'))
    for (const name of names) {
      const entry = entries.find((item) => item.name === name)
      if (!entry) continue
      const file = join(source.dir, name)
      if (name === 'README.txt') continue
      if (entry.isDirectory()) continue
      if (!entry.isFile()) continue
      if (!name.endsWith('.js')) continue
      live.add(file)
      try {
        const tool = loadCached(file, source)
        if (!tool) {
          notes.push(`已忽略 ${name}，缺少有效的 name / description`)
          continue
        }
        const owner = seen.get(tool.name)
        if (owner) {
          notes.push(`工具 ${tool.name} 与 ${owner} 重名，已保留先加载的定义`)
          continue
        }
        if (reservedNames.has(tool.name)) {
          notes.push(`工具名称已被占用: ${tool.name}`)
          continue
        }
        seen.set(tool.name, name)
        tools.push(tool)
      } catch (err) {
        notes.push(err instanceof Error ? err.message : String(err))
      }
    }
  }
  for (const file of cache.keys()) {
    if (!live.has(file)) cache.delete(file)
  }
  return { tools, notes }
}

export function findJsTool(name: string): JsTool | undefined {
  return inspectJsTools().tools.find((tool) => tool.name === name)
}

export async function callJsTool(
  tool: JsTool,
  args: Record<string, unknown>,
  ctx: ToolRunContext
): Promise<string> {
  const env = tool.packageId ? packageEnv(tool.packageId) : {}
  const record = tool.packageId ? findRecord(tool.packageId) : undefined
  const settled = await withRuntimeEnv(env, () =>
    withTimeout(
      Promise.resolve().then(() =>
        tool.run(args, {
          workspace: ctx.workspace,
          env: { ...env },
          agentId: ctx.agentId,
          packageDir: record ? recordRoot(record) : ''
        })
      ),
      runTimeoutMs,
      tool.name
    )
  )
  if (settled == null) throw new Error(`工具 ${tool.name} 没有返回结果`)
  const text = resultText(settled, tool.name)
  if (text.length <= maxResult) return text
  return `${text.slice(0, maxResult)}\n…(输出已截断)`
}

interface ToolOrigin {
  source: JsTool['source']
  packageId: string
  packageDir: string
}

interface SourceDir extends ToolOrigin {
  dir: string
}

function sources(): SourceDir[] {
  const list: SourceDir[] = [{ dir: userToolsDir(), source: 'user', packageId: '', packageDir: '' }]
  for (const record of listRecords()) {
    const root = recordRoot(record)
    list.push({
      dir: join(root, 'tools'),
      source: 'package',
      packageId: record.id,
      packageDir: root
    })
  }
  return list
}

function loadCached(file: string, source: ToolOrigin): JsTool | null {
  const info = statSync(file)
  if (info.size > maxFileBytes) throw new Error(`${fileName(file)} 超过 1MB`)
  const prev = cache.get(file)
  if (prev && prev.mtimeMs === info.mtimeMs) return prev.tool
  cache.delete(file)
  const tool = readToolModule(file, source)
  if (!tool) return null
  cache.set(file, { mtimeMs: info.mtimeMs, tool })
  return tool
}

function readToolModule(file: string, source: ToolOrigin): JsTool | null {
  const info = statSync(file)
  if (info.size > maxFileBytes) throw new Error(`${fileName(file)} 超过 1MB`)
  forget(file)
  let loaded: unknown
  try {
    loaded = localRequire(file)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('Unexpected token') || /\bexport\b/.test(message)) {
      throw new Error(
        `${fileName(file)} 必须使用 CommonJS：module.exports = { name, description, run }`,
        { cause: err }
      )
    }
    throw new Error(`加载 ${fileName(file)} 失败: ${message}`, { cause: err })
  }
  const mod = unwrap(loaded)
  if (!mod || typeof mod !== 'object') return null
  const record = mod as Record<string, unknown>
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  if (!toolNamePattern.test(name)) return null
  const description = typeof record.description === 'string' ? record.description.trim() : ''
  if (!description) return null
  if ([...description].length > 2048) throw new Error(`${fileName(file)} 的 description 过长`)
  const parameters = readParameters(file, record.parameters)
  if (typeof record.run !== 'function') throw new Error(`${fileName(file)} 必须提供 run 函数`)
  return {
    name,
    description,
    parameters,
    source: source.source,
    packageId: source.packageId,
    packageDir: source.packageDir,
    file,
    run: record.run as JsTool['run']
  }
}

function readParameters(file: string, value: unknown): JsToolParam[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw new Error(`${fileName(file)} 的 parameters 必须是数组`)
  const seen = new Set<string>()
  const parameters: JsToolParam[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`${fileName(file)} 的参数项必须是对象`)
    }
    const param = item as Record<string, unknown>
    const name = typeof param.name === 'string' ? param.name.trim() : ''
    if (!paramNamePattern.test(name)) throw new Error(`${fileName(file)} 的参数名无效: ${name}`)
    if (seen.has(name)) throw new Error(`${fileName(file)} 的参数名重复: ${name}`)
    seen.add(name)
    const type = typeof param.type === 'string' ? param.type.trim() : ''
    if (!paramTypes.has(type)) {
      throw new Error(
        `${fileName(file)} 的参数 ${name} 类型无效，只能是 string、number、integer、boolean`
      )
    }
    if (param.required != null && typeof param.required !== 'boolean') {
      throw new Error(`${fileName(file)} 的参数 ${name} 的 required 必须是布尔值`)
    }
    const description = typeof param.description === 'string' ? param.description.trim() : ''
    if (param.description != null && typeof param.description !== 'string') {
      throw new Error(`${fileName(file)} 的参数 ${name} 的 description 必须是字符串`)
    }
    parameters.push({
      name,
      type,
      description,
      required: param.required === true
    })
  }
  return parameters
}

function unwrap(loaded: unknown): unknown {
  if (!loaded || typeof loaded !== 'object') return loaded
  const record = loaded as Record<string, unknown>
  if (typeof record.run === 'function') return record
  if (record.default && typeof record.default === 'object') return record.default
  return record
}

function forget(file: string): void {
  try {
    const resolved = localRequire.resolve(file)
    delete localRequire.cache[resolved]
  } catch {
    // 文件还没被加载过
  }
}

function resultText(value: unknown, name: string): string {
  if (typeof value === 'string') return value
  let encoded: string | undefined
  try {
    encoded = JSON.stringify(value)
  } catch {
    throw new Error(`工具 ${name} 返回了无法序列化的结果`)
  }
  if (typeof encoded !== 'string') throw new Error(`工具 ${name} 返回了无法序列化的结果`)
  return encoded
}

function fileName(file: string): string {
  const parts = file.split(/[/\\]/)
  return parts[parts.length - 1] || file
}

function withTimeout<T>(task: Promise<T>, ms: number, name: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`工具 ${name} 执行超过 ${ms / 1000} 秒`)), ms)
    task.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    )
  })
}
