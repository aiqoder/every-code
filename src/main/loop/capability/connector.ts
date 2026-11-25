import { readFileSync, statSync } from 'fs'
import type { ConnectorConfig } from '../../../shared/capability'

/**
 * 连接器 = 一个 MCP Server 的连接定义，存成一个 JSON 文件：capabilities/connectors/<slug>.json。
 * slug 就是文件名（不含扩展名），也是服务端下发 MCP 调用时带的 mcpServer。
 *
 * {
 *   "name": "filesystem", "description": "读写本机文件",
 *   "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem"],
 *   "env": {}, "url": "", "headers": {}, "enabled": true,
 *   "tools": ["read_file", "write_file"]      // 可选：勾选启用的工具；不写表示全部
 * }
 */
const slugPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/
const transports = new Set(['stdio', 'http', 'sse'])
const maxFileBytes = 256 * 1024

export function connectorSlug(file: string): string {
  return file.replace(/\.json$/i, '')
}

export function isValidSlug(slug: string): boolean {
  return slugPattern.test(slug)
}

export function readConnectorFile(file: string): ConnectorConfig {
  const info = statSync(file)
  if (info.size > maxFileBytes) throw new Error('连接器文件超过 256KB')
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`连接器不是合法的 JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  return parseConnector(raw)
}

export function parseConnector(raw: unknown): ConnectorConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('连接器必须是一个 JSON 对象')
  }
  const record = raw as Record<string, unknown>
  const transport = text(record.transport).toLowerCase() || 'stdio'
  if (!transports.has(transport)) {
    throw new Error(`连接器的 transport 无效，只能是 stdio、http、sse: ${transport}`)
  }
  const command = text(record.command)
  const url = text(record.url)
  if (transport === 'stdio' && !command) throw new Error('stdio 连接器缺少 command')
  if (transport !== 'stdio' && !url) throw new Error(`${transport} 连接器缺少 url`)
  const config: ConnectorConfig = {
    name: text(record.name),
    description: text(record.description),
    transport,
    command,
    args: Array.isArray(record.args) ? record.args.map((item) => String(item)) : [],
    env: stringMap(record.env),
    url,
    headers: stringMap(record.headers),
    enabled: record.enabled !== false,
    tools: Array.isArray(record.tools) ? record.tools.map((item) => String(item).trim()).filter(Boolean) : []
  }
  return config
}

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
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
