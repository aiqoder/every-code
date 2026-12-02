/**
 * 本机能力目录：工具 / 技能 / MCP 配置。
 *
 * 这三类数据都以本机目录为同步源，页面上再投影到服务端库：
 * - 工具：<数据根>/tools/*.js
 * - 技能：<数据根>/skills/<目录>/SKILL.md
 * - MCP：<数据根>/mcp/<slug>.json
 */

export type LocalKind = 'tools' | 'skills' | 'mcp'

export interface LocalToolParam {
  name: string
  type: string
  description: string
  required: boolean
}

/** 一个工具文件（.js）的解析结果。id 是不带扩展名的文件名。 */
export interface LocalToolItem {
  kind: 'tools'
  id: string
  name: string
  description: string
  toolVersion: string
  parameters: LocalToolParam[]
  path: string
  size: number
  modifiedAt: string
  /** 文件加载失败时的原因；空串表示可用。 */
  error: string
}

/** 一个技能目录（根下有 SKILL.md）。id 是目录名。 */
export interface LocalSkillItem {
  kind: 'skills'
  id: string
  name: string
  description: string
  path: string
  fileCount: number
  size: number
  modifiedAt: string
  error: string
}

/** 连接器 JSON 的内容。文件名（不含扩展名）就是 slug。 */
export interface ConnectorConfig {
  name: string
  description: string
  transport: 'stdio' | 'http' | 'sse' | string
  command: string
  args: string[]
  env: Record<string, string>
  url: string
  headers: Record<string, string>
  enabled: boolean
  /** 勾选启用的 MCP 工具名；空数组表示全部。 */
  tools: string[]
}

/** 一个 MCP Server 的连接结果。连接失败时 tools 为空、error 写原因。 */
export interface ConnectorCatalog {
  slug: string
  status: 'connected' | 'error' | 'unknown'
  error: string
  tools: { name: string; description: string; inputSchema: unknown }[]
}

/** 一个 MCP 配置文件（mcp/<slug>.json）。 */
export interface LocalMcpItem {
  kind: 'mcp'
  slug: string
  name: string
  description: string
  path: string
  size: number
  modifiedAt: string
  config: ConnectorConfig | null
  error: string
}

export interface LocalLibrary {
  root: string
  tools: LocalToolItem[]
  skills: LocalSkillItem[]
  mcp: LocalMcpItem[]
  /** 目录级错误（读不到目录、文件过多等），条目级错误在各条目的 error 里。 */
  notes: string[]
}
