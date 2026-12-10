/**
 * 本机能力目录：工具 / 技能 / MCP 配置。
 *
 * 这三类数据都以本机目录为同步源，页面上再投影到服务端库：
 * - 工具：<数据根>/tools/*.js，以及 <数据根>/packages/<id>/<版本>/tools/*.js
 * - 技能：<数据根>/skills/<目录>/SKILL.md，以及安装包内的 skills/<目录>
 * - MCP：<数据根>/mcp/<slug>.json
 *
 * 安装包里的条目 readonly=true：它们由包目录决定，不能单独删，只能卸载或升级包。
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
  /** 来自安装包：不能单独删除，要卸载/升级所属包。 */
  readonly?: boolean
  /** 所属安装包的 id（readonly 时有值）。 */
  packageId?: string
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
  /** 来自安装包：不能单独删除，要卸载/升级所属包。 */
  readonly?: boolean
  /** 所属安装包的 id（readonly 时有值）。 */
  packageId?: string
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

/** 安装包落盘后的一个技能条目：dir 是实际目录名，origin 是包里的原名。 */
export interface AgentPackageSkill {
  dir: string
  origin: string
  name: string
  description: string
}

/** 安装包落盘后的一个工具条目：file 是实际文件名，name 是脚本导出的调用名。 */
export interface AgentPackageTool {
  file: string
  origin: string
  name: string
  description: string
}

/** 已安装的智能体包（<数据根>/packages/<id>/<版本>/ 目录）。 */
export interface InstalledAgentPackage {
  id: string
  /** 生效版本的目录；配置界面、工具执行都从这里取。 */
  dir: string
  name: string
  description: string
  version: string
  author: string
  systemPrompt: string
  avatar: string
  skills: AgentPackageSkill[]
  tools: AgentPackageTool[]
  /** 包里是否带 ui/index.html（包自带的配置界面）。 */
  hasUi: boolean
  installedAt: string
  updatedAt: string
}

/** 安装包自带的头像图片（包目录下的 icon.png），供上传到服务端用。 */
export interface AgentPackageIcon {
  /** data:image/png;base64,... 直接可以喂给 fetch/Blob。 */
  dataUrl: string
  mime: string
}

/** 安装结果：在落盘信息之外带上非致命提示与来源文件名。 */
export interface AgentPackageInstallResult extends InstalledAgentPackage {
  source: string
  warnings: string[]
}
