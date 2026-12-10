import { createRequire } from 'module'
import { existsSync, readdirSync, realpathSync, statSync } from 'fs'
import { join, resolve, sep } from 'path'
import { toolsDir } from '../paths'
import { installedPackageIds, packageDir, packagesRoot } from '../local/packagePaths'
import { sessionRuntimeEnv, withRuntimeEnv } from '../client'
import { builtinTools } from './builtin'
import { DEFAULT_TOOL_VERSION } from '../../../shared/loop'
import type { JsToolParam, ToolRunContext, ToolSource } from './types'

/**
 * 工具分两路：内置工具在主进程里静态注册（见 ./builtin），用户工具按下面的
 * .js 格式（CommonJS，一个文件一个工具）在运行期从 <数据根>/tools 加载：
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
 * ctx.workspace / ctx.env / ctx.agentId。ctx.env 是本机登录态。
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
  /** 工具定义版本；没写时按 DEFAULT_TOOL_VERSION 注册。 */
  toolVersion: string
  description: string
  parameters: JsToolParam[]
  /** builtin 来自主进程内置注册表，用户不能用同名工具替换。 */
  source: ToolSource
  /** 内置工具记作 builtin:<name>，其余是磁盘上的文件路径。 */
  file: string
  /** 本工具自己的执行上限；空值走默认 150 秒。 */
  timeoutMs?: number
  /** 长驻工具不占运行时环境锁，见 BuiltinToolDefinition.longRunning。 */
  longRunning?: boolean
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

/**
 * 扫描本机工具：内置 → <数据根>/tools。
 * 同名先到先得，内置工具先占住名字，用户目录里的同名文件只记一条 note。
 * agentId 参数仅为兼容旧调用保留，工具不再按智能体复制。
 */
export function inspectJsTools(_agentId = ''): JsToolScan {
  const notes: string[] = []
  const tools: JsTool[] = []
  const seen = new Map<string, string>()
  const live = new Set<string>()
  for (const def of builtinTools) {
    tools.push({
      name: def.name,
      toolVersion: def.version,
      description: def.description,
      parameters: def.parameters,
      source: 'builtin',
      file: `builtin:${def.name}`,
      timeoutMs: def.timeoutMs,
      longRunning: def.longRunning,
      run: async (args, ctx) => def.run(args, ctx)
    })
    seen.set(def.name, '内置工具')
  }
  let entries
  try {
    entries = readdirSync(toolsDir(), { withFileTypes: true })
  } catch {
    entries = []
  }
  const names = entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'zh'))
  for (const name of names) {
    const entry = entries.find((item) => item.name === name)
    if (!entry) continue
    const file = join(toolsDir(), name)
    if (name === 'README.txt' || name.startsWith('.')) continue
    if (!entry.isFile() || !name.endsWith('.js')) continue
    live.add(file)
    try {
      const tool = loadCached(file)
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
  for (const file of cache.keys()) {
    if (!live.has(file)) cache.delete(file)
  }
  return { tools, notes }
}

export function findJsTool(name: string): JsTool | undefined {
  return inspectJsTools().tools.find((tool) => tool.name === name) ?? findJsToolInPackages(name)
}

/**
 * 没带 folder 的旧帧（控制台手建条目、升级前同步过的条目）按名字兜底。
 * 先查 <数据根>/tools，再按包扫一遍；包内工具不再复制到根目录，所以这一步不能少。
 */
export function findJsToolInPackages(name: string): JsTool | undefined {
  for (const id of installedPackageIds()) {
    const dir = packageDir(id)
    if (!dir) continue
    const toolsInDir = join(dir, 'tools')
    for (const fileNameOnly of toolFiles(toolsInDir)) {
      const file = join(toolsInDir, fileNameOnly)
      try {
        const tool = loadCached(file)
        if (tool && tool.name === name) return tool
      } catch {
        // 单个包内工具坏了不影响按名字找其它工具
      }
    }
  }
  return undefined
}

function toolFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.js$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/**
 * 按绝对路径加载一个工具，服务端下发的 tool_call 帧带 folder 时走这里。
 * 只允许 <数据根>/tools 或 <数据根>/packages 下的 .js：帧来自控制面，
 * 但脚本执行在本机，不能凭一个路径参数去 require 磁盘上任意位置的代码。
 */
export function loadJsToolAt(file: string): JsTool {
  const abs = toolFilePath(file)
  const tool = loadCached(abs)
  if (!tool) throw new Error(`${fileName(abs)} 缺少有效的 name / description / run`)
  return tool
}

/**
 * 校验并规范化帧上下发的工具路径。做三件事：
 * 1. 后缀必须是 .js，必须已存在且是普通文件；
 * 2. 用 realpath 解开软链后再比，避免目录里放一条指向外部的链接绕过检查；
 * 3. 必须落在 <数据根>/tools 或 <数据根>/packages 内；Windows 路径按大小写不敏感比较。
 */
export function toolFilePath(file: string): string {
  const raw = typeof file === 'string' ? file.trim() : ''
  if (!raw) throw new Error('工具路径为空')
  const abs = resolve(raw)
  if (!abs.toLowerCase().endsWith('.js')) throw new Error(`工具文件必须是 .js: ${raw}`)
  if (!existsSync(abs)) throw new Error(`工具文件不存在: ${raw}`)
  const real = realpathSync(abs)
  const roots = [toolsDir(), packagesRoot()]
    .filter((dir) => existsSync(dir))
    .map((dir) => realpathSync(dir))
  if (!roots.some((root) => isUnder(real, root))) {
    throw new Error(`工具路径不在本机工具目录或安装包目录内: ${raw}`)
  }
  if (!statSync(real).isFile()) throw new Error(`工具路径不是文件: ${raw}`)
  return real
}

function isUnder(file: string, root: string): boolean {
  const normalize = (value: string): string =>
    process.platform === 'win32' ? value.toLowerCase() : value
  const target = normalize(file)
  const base = normalize(root)
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
}

/**
 * 只读一个工具文件的定义（名称、描述、参数），不注册、不留模块缓存。
 * 能力中心列目录用：文件不合规时抛错，调用方把原因展示给用户。
 */
export function describeToolFile(file: string): {
  name: string
  toolVersion: string
  description: string
  parameters: JsToolParam[]
} {
  const tool = readToolModule(file)
  if (!tool) throw new Error('缺少有效的 name / description')
  forget(file)
  return {
    name: tool.name,
    toolVersion: tool.toolVersion,
    description: tool.description,
    parameters: tool.parameters
  }
}

export async function callJsTool(
  tool: JsTool,
  args: Record<string, unknown>,
  ctx: ToolRunContext
): Promise<string> {
  const env = sessionRuntimeEnv()
  // 包自带配置（agent-config/<id>.json）在会话环境之后合并：允许覆盖同名键，
  // 但不会把登录态整体换掉。
  const merged = { ...env, ...ctx.env }
  // 长驻工具（@ 召唤要等一整轮子会话）不能占着环境锁：锁是串行的，
  // 子会话里的 read / shell 会排在它后面，直到整轮跑完才动，等于死锁。
  // 这类工具不 spawn 子进程、不读登录态，绕开 gate 直接跑。
  const invoke = (): Promise<unknown> =>
    withTimeout(
      Promise.resolve().then(() =>
        tool.run(args, {
          workspace: ctx.workspace,
          env: merged,
          agentId: ctx.agentId,
          packageDir: ctx.packageDir,
          toolCallId: ctx.toolCallId
        })
      ),
      tool.timeoutMs ?? runTimeoutMs,
      tool.name
    )
  const settled = tool.longRunning ? await invoke() : await withRuntimeEnv(merged, invoke)
  if (settled == null) throw new Error(`工具 ${tool.name} 没有返回结果`)
  const text = resultText(settled, tool.name)
  if (text.length <= maxResult) return text
  return `${text.slice(0, maxResult)}\n…(输出已截断)`
}

function loadCached(file: string): JsTool | null {
  const info = statSync(file)
  if (info.size > maxFileBytes) throw new Error(`${fileName(file)} 超过 1MB`)
  const prev = cache.get(file)
  if (prev && prev.mtimeMs === info.mtimeMs) return prev.tool
  cache.delete(file)
  const tool = readToolModule(file)
  if (!tool) return null
  cache.set(file, { mtimeMs: info.mtimeMs, tool })
  return tool
}

function readToolModule(file: string): JsTool | null {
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
  const toolVersion = readVersion(file, record.version)
  const parameters = readParameters(file, record.parameters)
  if (typeof record.run !== 'function') throw new Error(`${fileName(file)} 必须提供 run 函数`)
  return {
    name,
    toolVersion,
    description,
    parameters,
    source: 'user',
    file,
    run: record.run as JsTool['run']
  }
}

const versionPattern = /^\d+(\.\d+){0,2}$/

/** 工具版本：没写按默认版本；写了必须是 1 / 1.0 / 1.0.0 这类纯数字点分格式。 */
function readVersion(file: string, value: unknown): string {
  if (value == null || value === '') return DEFAULT_TOOL_VERSION
  const version = typeof value === 'string' ? value.trim() : ''
  if (!versionPattern.test(version)) {
    throw new Error(`${fileName(file)} 的 version 无效，只支持 1 / 1.0 / 1.0.0 这类格式`)
  }
  return version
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
