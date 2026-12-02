import { readdirSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { ConnectorCatalog, ConnectorConfig, LocalMcpItem } from '../../../shared/local'
import { mcpDir } from '../paths'
import { syncMcpServers } from '../mcp/manager'
import { connectorSlug, isValidSlug, parseConnector, readConnectorFile } from './connector'

/** 扫描 <数据根>/mcp 下的 Server 配置；单个文件读不出来不影响其它条目。 */
export function listLocalMcp(): LocalMcpItem[] {
  const root = mcpDir()
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const items: LocalMcpItem[] = []
  const names = entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'zh'))
  for (const name of names) {
    if (!entryFile(entries, name)) continue
    if (name.startsWith('.') || !/\.json$/i.test(name)) continue
    const slug = connectorSlug(name)
    if (!isValidSlug(slug)) continue
    const file = join(root, name)
    try {
      const info = statSync(file)
      const config = readConnectorFile(file)
      items.push({
        kind: 'mcp',
        slug,
        name: config.name || slug,
        description: config.description,
        path: file,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
        config,
        error: ''
      })
    } catch (err) {
      let size = 0
      let modifiedAt = ''
      try {
        const info = statSync(file)
        size = info.size
        modifiedAt = info.mtime.toISOString()
      } catch {
        // 文件刚好被删掉
      }
      items.push({
        kind: 'mcp',
        slug,
        name: slug,
        description: '',
        path: file,
        size,
        modifiedAt,
        config: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }
  return items
}

export function readLocalMcp(slug: string): ConnectorConfig | null {
  const name = safeSlug(slug)
  try {
    return readConnectorFile(join(mcpDir(), `${name}.json`))
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
}

/** 保存前统一过一遍解析，避免把无效 JSON 写进目录。 */
export function saveLocalMcp(slug: string, config: ConnectorConfig): ConnectorConfig {
  const name = safeSlug(slug)
  const normalized = parseConnector(config)
  writeFileSync(join(mcpDir(), `${name}.json`), `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  return normalized
}

export function removeLocalMcp(slug: string): void {
  const name = safeSlug(slug)
  try {
    unlinkSync(join(mcpDir(), `${name}.json`))
  } catch (err) {
    if (isMissing(err)) return
    throw err
  }
}

/** 连接所有启用的本机 MCP Server，返回各 Server 的工具目录。 */
export async function ensureLocalMcp(force = false): Promise<ConnectorCatalog[]> {
  const configs = listLocalMcp().flatMap((item) => {
    const config = item.config
    if (!config) return []
    return [
      {
        id: 0,
        slug: item.slug,
        transport: normalizeTransport(config.transport),
        command: config.command,
        args: config.args,
        env: config.env,
        url: config.url,
        headers: config.headers,
        tools: config.tools,
        enabled: config.enabled
      }
    ]
  })
  const results = await syncMcpServers(configs, force)
  return results.map((result) => ({
    slug: result.slug,
    status: result.error ? 'error' : 'connected',
    error: result.error,
    tools: result.tools
  }))
}

/** 页面用：按 slug 索引的连接状态。 */
export async function localMcpCatalogs(force = true): Promise<Record<string, ConnectorCatalog>> {
  const list = await ensureLocalMcp(force)
  const map: Record<string, ConnectorCatalog> = {}
  for (const item of list) map[item.slug] = item
  return map
}

function normalizeTransport(value: string): 'stdio' | 'http' | 'sse' {
  return value === 'http' || value === 'sse' ? value : 'stdio'
}

function entryFile(
  entries: { name: string; isFile(): boolean }[],
  name: string
): boolean {
  return Boolean(entries.find((item) => item.name === name)?.isFile())
}

function safeSlug(slug: string): string {
  const name = String(slug || '').trim()
  if (!isValidSlug(name)) throw new Error(`连接器标识无效: ${slug}`)
  return name
}

function isMissing(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')
}
