/**
 * 包清单没有写 predefinedTools 时默认可用的内置工具，与服务端
 * agentdef.DefaultPackagePredefinedTools 一致：全部内置编码工具，只排除 write_stdin。
 */
export const DEFAULT_PREDEFINED_TOOLS = [
  'read',
  'write',
  'edit',
  'rm',
  'grep',
  'find',
  'shell_exec',
  'webfetch'
] as const

/** 与 chengzi-agent-server pkg/clienthub/protocol 对齐的 WebSocket 帧。 */

export interface CallMetadata {
  id?: string
  agentId?: string
  name?: string
  description?: string
  /** 技能目录。只用于 skill_call / skill_runner，不是工具的工作目录。 */
  folder?: string
  /**
   * 本次工具调用应使用的本机工作目录。为空时沿用全局工作目录，
   * 兼容没带这个字段的旧服务端。
   */
  workspace?: string
  /** 非空表示 MCP 工具调用：按 slug 找已连接的 Server，用原始工具名执行。 */
  mcpServer?: string
  mcpTool?: string
}

/** 服务端 /mcp/servers 下发给主进程的一份连接配置。 */
export interface McpServerConfig {
  id: number
  slug: string
  /** stdio=本机命令；http=Streamable HTTP；sse=旧版 HTTP+SSE 双端点。 */
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  enabled: boolean
}

/** 主进程连接一台 Server 后的目录结果，渲染层原样回传服务端。 */
export interface McpCatalogResult {
  id: number
  slug: string
  tools: { name: string; description: string; inputSchema: unknown }[]
  error: string
}

export interface LoopMessage {
  type: string
  id?: string
  metadata?: CallMetadata
  payload?: unknown
  data?: string
  error?: string
}

export type LoopSkillSource = 'claude' | 'project' | 'agents' | 'package'

/** 工作目录及用户给它起的显示名（空串表示用末级文件夹名）。 */
export interface WorkspaceEntry {
  path: string
  name: string
}

export type LoopToolSource = 'builtin' | 'user' | 'package'

export interface LoopToolInfo {
  name: string
  description: string
  source: LoopToolSource
  /** source=package 时所属插件 id。 */
  packageId?: string
  /** source=package 时插件版本。 */
  version?: string
}

export interface LoopSkillInfo {
  id: string
  name: string
  description: string
  folder: string
  source: LoopSkillSource
}

export interface LoopPackageSkill {
  name: string
  description: string
  folder: string
}

export interface LoopPackageToolParam {
  name: string
  type: string
  description: string
  required: boolean
}

export interface LoopPackageTool {
  name: string
  description: string
  parameters: LoopPackageToolParam[]
}

export interface LoopPackage {
  id: string
  name: string
  description: string
  version: string
  author: string
  avatar: string
  systemPrompt: string
  maxSteps: number
  remoteId: number | null
  /** store=智能体商店装的；local=本地 .cpk 导入的。商店页据此判断能不能检查更新。 */
  source: 'store' | 'local'
  skills: LoopPackageSkill[]
  tools: LoopPackageTool[]
  /**
   * 包声明选装的服务端预定义工具名（read/edit 这类）。
   * 这些工具的实现随软件发布，不属于包，同步时只建立绑定。
   * undefined 表示 manifest 没声明，交服务端用默认名单。
   */
  predefinedTools?: string[]
  /** 包内带 ui/index.html：有自定义配置界面。 */
  hasUi: boolean
  /** 本机已保存过配置值。是否填全由插件界面自己判断。 */
  configured: boolean
  installDir: string
}

export interface LoopAgentHome {
  toolsDir: string
  packages: LoopPackage[]
  toolNotes: string[]
}

export interface LoopInventory {
  toolsDir: string
  tools: LoopToolInfo[]
  skills: LoopSkillInfo[]
  toolNotes: string[]
}

export const LoopType = {
  toolCall: 'tool_call',
  toolResult: 'tool_result',
  skillCall: 'skill_call',
  skillResult: 'skill_result',
  skillRunner: 'skill_runner',
  skillRunnerResult: 'skill_runner_result',
  skillLoad: 'skill_load',
  skillContent: 'skill_content',
  /** 局域网模型供应商隧道：服务端下发一次本机代发的 HTTP 请求。 */
  httpProxyRequest: 'http_proxy_request',
  /** 隧道响应头帧 / 终止帧。 */
  httpProxyResult: 'http_proxy_result',
  /** 隧道响应体分块，data 为 base64。 */
  httpProxyChunk: 'http_proxy_chunk',
  ping: 'ping',
  pong: 'pong',
  error: 'error',
  /** 上线后与本机工具变化时上报清单，服务端据此决定暴露哪些客户端执行工具。 */
  clientInventory: 'client_inventory'
} as const

/** 本机工具清单上报载荷。与 protocol.ClientInventoryPayload 对齐。 */
export interface ClientInventoryPayload {
  tools: { name: string; source?: string; packageId?: string; version?: string }[]
}

/** 服务端下发的隧道请求；body 为 base64 编码。 */
export interface HTTPProxyRequestPayload {
  url: string
  method: string
  headers?: Record<string, string>
  body?: string
}

/** 隧道响应头帧：statusCode/headers；error 非空表示本地请求失败。 */
export interface HTTPProxyResultPayload {
  statusCode?: number
  headers?: Record<string, string>
  error?: string
}

/** 隧道响应体分块；data 为 base64。 */
export interface HTTPProxyChunkPayload {
  data: string
}

/** 主进程回给渲染进程的单帧。`type` 对应 LoopType 里的三帧之一。 */
export interface LoopProxyFrame {
  type: 'http_proxy_result' | 'http_proxy_chunk'
  payload?: HTTPProxyResultPayload | HTTPProxyChunkPayload
  error?: string
}
