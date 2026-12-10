import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  getDefaultEnvironment,
  StdioClientTransport
} from '@modelcontextprotocol/sdk/client/stdio.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { McpCatalogResult, McpServerConfig } from '../../../shared/loop'
import { mcpDir } from '../paths'
import { buildStdioEnv } from './env'
import { resolveAgentBrowserInvocation } from '../../browser/bin'

/**
 * MCP 连接管理。配置由渲染层从服务端拉取后经 IPC 传入；
 * 这里只负责连接、tools/list 缓存与 tools/call 路由，不落盘、不读服务端。
 *
 * stdio 子进程 env 用 SDK 的安全默认环境 + 用户配置的键值，PATH 按用户终端补齐
 * （打包后的 GUI 应用只继承系统 PATH，npx/node 装在用户目录里就会 ENOENT）。
 */

const CALL_TIMEOUT_MS = 150_000
const CONNECT_TIMEOUT_MS = 30_000
const MAX_RESULT = 100_000
const MAX_TOOLS = 200

interface Entry {
  config: McpServerConfig
  fingerprint: string
  client: Client | null
  catalog: McpCatalogResult
}

const entries = new Map<string, Entry>()

/**
 * 服务端按名称派生 slug，可能与本机连接器文件名不同（中文名会退化成哈希）。
 * 服务端下发工具调用时带的是它自己的 slug，这里保留一张「服务端 slug → 本机 slug」
 * 的映射，执行时先还原再找连接。
 */
const remoteAliases = new Map<string, string>()

function aliasesFile(): string {
  return join(mcpDir(), '.aliases.json')
}

/** 启动时把上次登记的映射读回来，重启后服务端仍能路由到本机连接。 */
function loadMcpAliases(): void {
  try {
    const raw = JSON.parse(readFileSync(aliasesFile(), 'utf8')) as Record<string, unknown>
    for (const [remote, local] of Object.entries(raw)) {
      const from = String(remote || '').trim()
      const to = typeof local === 'string' ? local.trim() : ''
      if (from && to && from !== to) remoteAliases.set(from, to)
    }
  } catch {
    // 没有映射文件或内容损坏时按空映射处理
  }
}

function saveMcpAliases(): void {
  try {
    writeFileSync(
      aliasesFile(),
      `${JSON.stringify(Object.fromEntries(remoteAliases), null, 2)}\n`,
      'utf8'
    )
  } catch {
    // 写不进去也不影响本次运行
  }
}

/** 登记服务端 slug 到本机 slug 的映射；同名（或已一致）的忽略。 */
export function registerMcpAliases(pairs: Record<string, string>): void {
  let changed = false
  for (const [remote, local] of Object.entries(pairs || {})) {
    const from = remote.trim()
    const to = local.trim()
    if (!from || !to || from === to || remoteAliases.get(from) === to) continue
    remoteAliases.set(from, to)
    changed = true
  }
  if (changed) saveMcpAliases()
}

loadMcpAliases()

function fingerprintOf(config: McpServerConfig): string {
  return JSON.stringify([
    config.transport,
    config.command || '',
    config.args || [],
    config.env || {},
    config.url || '',
    config.headers || {},
    config.tools || []
  ])
}

async function connect(config: McpServerConfig): Promise<Entry> {
  const entry: Entry = {
    config,
    fingerprint: fingerprintOf(config),
    client: null,
    catalog: { id: config.id, slug: config.slug, tools: [], error: '' }
  }
  const client = new Client({ name: 'every-code', version: '1.3.0' })
  try {
    if (config.transport === 'stdio') {
      if (!config.command) throw new Error('缺少启动命令')
      // PATH 由 buildStdioEnv 按登录终端补齐：SDK 默认环境里带的 GUI PATH 里没有 npx。
      const env = await buildStdioEnv(getDefaultEnvironment(), config.env)
      // agent-browser 统一走应用内置的那份：服务端连接器里写的全局路径/命令名
      // 可能指向用户自己装的旧版本，甚至根本没装。
      const launch = resolveAgentBrowserInvocation(config.command, config.args || [])
      const transport = new StdioClientTransport({
        command: launch.command,
        args: launch.args,
        env,
        stderr: 'pipe'
      })
      await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `连接 ${config.slug} 超时`)
    } else {
      if (!config.url) throw new Error('缺少服务地址')
      // http = 现行 Streamable HTTP（2025-03-26）；sse = 旧版 HTTP+SSE 双端点规范。
      const transport =
        config.transport === 'sse'
          ? new SSEClientTransport(new URL(config.url), {
              requestInit: { headers: config.headers || {} }
            })
          : new StreamableHTTPClientTransport(new URL(config.url), {
              requestInit: { headers: config.headers || {} }
            })
      await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `连接 ${config.slug} 超时`)
    }
    const listed = await withTimeout(
      client.listTools(),
      CONNECT_TIMEOUT_MS,
      `读取 ${config.slug} 工具目录超时`
    )
    // 连接器里勾选的工具白名单：空数组表示全部；不在白名单的不上报服务端。
    const allowed = config.tools && config.tools.length ? new Set(config.tools) : null
    entry.client = client
    entry.catalog.tools = (listed.tools || [])
      .filter((tool) => !allowed || allowed.has(tool.name))
      .slice(0, MAX_TOOLS)
      .map((tool) => ({
        name: tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || { type: 'object', properties: {} }
      }))
  } catch (err) {
    entry.catalog.error = describeError(err, config)
    await client.close().catch(() => {})
  }
  return entry
}

/**
 * spawn ENOENT 多半是 PATH 里没有这个命令（nvm/Homebrew 装 npx），
 * 直接抛 errno 用户看不懂，换成能动手的说法。
 */
function describeError(err: unknown, config: McpServerConfig): string {
  const message = err instanceof Error ? err.message : String(err)
  if (config.transport === 'stdio' && /ENOENT/i.test(message)) {
    const command = (config.command || '').trim() || 'npx'
    return `找不到命令「${command}」：已按终端 PATH 补过仍未找到。请在连接器里把 command 写成绝对路径（终端执行 which ${command} 可查看），或者把启动命令装到系统目录。`
  }
  return message
}

/**
 * 对齐一份配置清单：新增/变更的重连，禁用与移除的关闭，未变的复用连接。
 * force 为 true 时对复用连接也重新拉取工具目录（页面「同步工具」按钮）。
 */
export async function syncMcpServers(
  configs: McpServerConfig[],
  force = false
): Promise<McpCatalogResult[]> {
  const wanted = new Map<string, McpServerConfig>()
  for (const config of configs) {
    if (config?.slug && config.enabled) wanted.set(config.slug, config)
  }
  for (const [slug, entry] of entries) {
    const next = wanted.get(slug)
    if (!next || fingerprintOf(next) !== entry.fingerprint || (force && !entry.client)) {
      await entry.client?.close().catch(() => {})
      entries.delete(slug)
    }
  }
  const results: McpCatalogResult[] = []
  for (const [slug, config] of wanted) {
    let entry = entries.get(slug)
    if (!entry || force) {
      if (entry) {
        await entry.client?.close().catch(() => {})
        entries.delete(slug)
      }
      entry = await connect(config)
      entries.set(slug, entry)
    }
    results.push({ ...entry.catalog, id: config.id })
  }
  return results
}

/**
 * 重连所有 agent-browser 连接器。
 *
 * 浏览器的「当前标签」变了以后，MCP 进程里记着的还是旧标签（甚至是应用主界面）。
 * 这里按 slug 重建连接，让新进程在启动时读到刚写好的会话绑定。串行执行，避免
 * 连续切标签时同时拉起多个进程。
 */
let browserReconnectChain: Promise<void> = Promise.resolve()

export function reconnectAgentBrowserConnectors(): Promise<void> {
  browserReconnectChain = browserReconnectChain
    .then(async () => {
      for (const [slug, entry] of [...entries]) {
        if (!(entry.config.command || '').includes('agent-browser')) continue
        if (!entry.client) continue
        await entry.client.close().catch(() => {})
        entries.delete(slug)
        entries.set(slug, await connect(entry.config))
      }
    })
    .catch(() => undefined)
  return browserReconnectChain
}

/** 执行一次 MCP 工具调用，结果转成模型可读文本。 */
export async function callMcpTool(
  slug: string,
  tool: string,
  args: Record<string, unknown>
): Promise<string> {
  // 上报过的连接器：服务端可能用派生 slug 调用，先还原成本机文件名。
  const localSlug = remoteAliases.get(slug) ?? slug
  const entry = entries.get(localSlug)
  if (!entry?.client) {
    const reason = entry?.catalog.error || '未连接，请在 MCP 服务页同步后重试'
    throw new Error(`MCP 服务 ${slug} 不可用：${reason}`)
  }
  const result = (await entry.client.callTool({ name: tool, arguments: args }, undefined, {
    timeout: CALL_TIMEOUT_MS
  })) as { isError?: boolean }
  const text = resultText(result)
  if (result.isError) throw new Error(text || `MCP 工具 ${tool} 执行失败`)
  if (text.length <= MAX_RESULT) return text
  return `${text.slice(0, MAX_RESULT)}\n…(输出已截断)`
}

export async function closeAllMcp(): Promise<void> {
  const closing = [...entries.values()].map((entry) => entry.client?.close().catch(() => {}))
  entries.clear()
  await Promise.all(closing)
}

/** content blocks → 文本：text 拼接；结构化结果转 JSON；图片只给占位说明。 */
function resultText(raw: unknown): string {
  const result = (raw ?? {}) as { content?: unknown; structuredContent?: unknown }
  if (result.structuredContent != null) {
    try {
      return JSON.stringify(result.structuredContent)
    } catch {
      // 落回 content
    }
  }
  const blocks = Array.isArray(result.content) ? result.content : []
  const parts: string[] = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    const item = block as Record<string, unknown>
    if (item.type === 'text' && typeof item.text === 'string') {
      parts.push(item.text)
    } else if (item.type === 'image') {
      parts.push(`[图片 ${typeof item.mimeType === 'string' ? item.mimeType : 'image'}，已省略]`)
    } else if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
      const resource = item.resource as Record<string, unknown>
      if (typeof resource.text === 'string') parts.push(resource.text)
      else parts.push(`[资源 ${typeof resource.uri === 'string' ? resource.uri : ''}]`)
    }
  }
  return parts.join('\n')
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}
