/**
 * 能力中心：工具 / 技能 / 连接器（MCP）的总目录，以及它们与智能体的绑定。
 *
 * 两条规则：
 * - 导入 = 复制到能力中心总目录（capabilities/{tools,skills,connectors}）；
 * - 绑定 = 从总目录复制到智能体目录（agents/<agent-id>/…）。
 * 两者都是复制，不是引用：原件删了，副本照常可用。
 */

export type CapabilityKind = 'tools' | 'skills' | 'connectors'

export interface CapabilityToolParam {
  name: string
  type: string
  description: string
  required: boolean
}

/** 总目录里的一个工具（一个 .js 文件）。id 是不带扩展名的文件名。 */
export interface CapabilityToolItem {
  kind: 'tools'
  id: string
  /** 工具注册名（module.exports.name）；文件无效时为空。 */
  name: string
  description: string
  parameters: CapabilityToolParam[]
  path: string
  size: number
  modifiedAt: string
  /** 文件加载失败时的原因；空串表示可用。 */
  error: string
}

/** 总目录里的一个技能（一个目录，根下有 SKILL.md）。id 是目录名。 */
export interface CapabilitySkillItem {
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
  /** 连接器工具名（MCP tools/list 的原始 name）；现在只用于展示，与工具注册名一致。 */
  tools: string[]
}

/** 总目录里的一个连接器（一个 .json 文件）。id 是不带扩展名的文件名。 */
export interface CapabilityConnectorItem {
  kind: 'connectors'
  id: string
  name: string
  description: string
  transport: string
  /** stdio 显示命令，http / sse 显示地址。 */
  target: string
  path: string
  size: number
  modifiedAt: string
  /** env 或 headers 里有非空值（可能含 Token）。 */
  hasSecret: boolean
  enabled: boolean
  /** 勾选启用的工具名；undefined 表示全部启用。 */
  tools?: string[]
  error: string
}

export type CapabilityItem = CapabilityToolItem | CapabilitySkillItem | CapabilityConnectorItem

/** 一份连接器连接后的工具目录。连接失败时 tools 为空、error 写原因。 */
export interface ConnectorCatalog {
  slug: string
  /** 最近一次连接结果。 */
  status: 'connected' | 'error' | 'unknown'
  error: string
  tools: { name: string; description: string; inputSchema: unknown }[]
}

/** 能力中心一次返回的全部数据：总目录 + 使用情况。 */
export interface CapabilityLibraryResult {
  library: CapabilityLibrary
  usage: CapabilityUsage[]
}

export interface CapabilityLibrary {
  root: string
  tools: CapabilityToolItem[]
  skills: CapabilitySkillItem[]
  connectors: CapabilityConnectorItem[]
  /** 连接器的连接状态与工具目录，按 slug 索引。 */
  catalogs: Record<string, ConnectorCatalog>
}

/** 智能体里某个条目相对能力中心原件的状态。 */
export type BoundState = 'bound' | 'changed' | 'unbound' | 'orphan'

export interface BoundEntry {
  id: string
  name: string
  description: string
  state: BoundState
  /** 连接器：这个智能体勾选启用的工具。 */
  tools?: string[]
}

/** agents/<id>/capabilities.json 里的一条记录。 */
export interface BoundEntryFile {
  id: string
  name: string
  description: string
  /** 复制时能力中心原件的哈希。 */
  sourceHash: string
  copiedAt: string
}

export interface BoundConnectorFile extends BoundEntryFile {
  /** 勾选启用的工具；不写表示这个连接器的全部工具。 */
  tools?: string[]
}

export interface CapabilitiesFile {
  version: 1
  agent: { id: string; version: string }
  bound: { tools: BoundEntryFile[]; skills: BoundEntryFile[]; connectors: BoundConnectorFile[] }
  /** 这个智能体启用的内置工具；不写表示按包清单（或全局默认名单）。 */
  predefinedTools?: string[]
  updatedAt: string
}

/** 某个智能体目录里的绑定状态：已经复制了哪些能力、相对原件有没有变化。 */
export interface AgentCapabilityState {
  agentId: string
  dir: string
  /** 目录是否已创建（没保存过的智能体只有包，没有稳定目录）。 */
  exists: boolean
  tools: BoundEntry[]
  skills: BoundEntry[]
  connectors: BoundEntry[]
  /** 用户勾选过的内置工具；undefined 表示还没改过，按包清单全启用。 */
  predefinedTools?: string[]
}

/** 一次保存提交的勾选结果。数组为空表示这一类全部不绑定。 */
export interface CapabilitySelection {
  tools: string[]
  skills: string[]
  connectors: { id: string; tools: string[] }[]
  /** 内置工具的勾选结果；不传表示不改动。 */
  predefinedTools?: string[]
}

export interface SaveBindingsResult {
  /** 复制进智能体目录的条目数。 */
  copied: number
  /** 从智能体目录删除的副本数。 */
  removed: number
  /** 覆盖前做了备份的条目数。 */
  backedUp: number
}

/** 能力中心总目录的一个条目被哪些智能体使用。 */
export interface CapabilityUsage {
  kind: CapabilityKind
  id: string
  /** 正在使用副本的智能体 id。 */
  agents: string[]
}

/** 发起对话时带给服务端的本机智能体运行时清单。 */
export interface LocalAgentManifest {
  id: string
  name: string
  version: string
  systemPrompt: string
  maxSteps: number
  tools: { name: string; description: string; parameters: CapabilityToolParam[] }[]
  predefinedTools: string[]
  skills: { name: string; description: string; folder: string }[]
  mcp: {
    server: string
    tool: string
    name: string
    description: string
    inputSchema: unknown
  }[]
}

/** 智能体商店的一个版本。notes 是服务端下发的版本更新说明。 */
export interface StoreVersion {
  id: number
  version: string
  notes: string
  pkgId: string
  minClientVersion: string
  sha256: string
  size: number
  status: string
  publishedAt?: string
  createdAt: string
}

export interface StoreItem {
  id: number
  slug: string
  name: string
  description: string
  author: string
  icon: string
  status: string
  sort: number
  latest?: StoreVersion
  versions?: StoreVersion[]
  createdAt: string
  updatedAt: string
}
