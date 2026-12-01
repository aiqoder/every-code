/** 与 chengzi-agent-server pkg/clienthub/protocol 对齐的 WebSocket 帧。 */

/**
 * 工具定义的默认版本。用户/插件工具没有在模块里写 version 时按这个版本注册；
 * 版本只用于「服务端定义 ↔ 客户端实现」的匹配，不参与排序，不做语义比较。
 */
export const DEFAULT_TOOL_VERSION = '1.0.0'

/** 主进程执行通道的连接状态；渲染层只展示，不自行连接 WebSocket。 */
export type LoopExecutionStatus = 'idle' | 'connecting' | 'open' | 'closed'

export interface CallMetadata {
  id?: string
  agentId?: string
  name?: string
  description?: string
  /**
   * 服务端要调用的工具版本。非空时必须与本机该工具的版本完全一致，
   * 否则拒绝执行——避免服务端定义已升级、客户端实现还是旧版时静默跑错。
   */
  toolVersion?: string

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
  /** 工具定义版本；服务端全局工具库按 name + 这个版本匹配。 */
  toolVersion: string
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
  /** 工具定义版本；包升级后工具参数变了就应当一起改。 */
  version: string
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
  remoteId: number | null
  /** store=智能体商店装的；local=本地 .cpk 导入的。商店页据此判断能不能检查更新。 */
  source: 'store' | 'local'
  skills: LoopPackageSkill[]
  tools: LoopPackageTool[]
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

/** 本机运行环境。同步给服务端，用于系统提示词首行，避免服务端猜平台。 */
export interface LoopSystemInfo {
  os: string
  osVersion: string
  arch: string
}

export interface LoopInventory {
  toolsDir: string
  tools: LoopToolInfo[]
  skills: LoopSkillInfo[]
  toolNotes: string[]
  system: LoopSystemInfo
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
  /** 上线后上报「本机实现了哪些客户端执行类工具」，服务端据此决定挂不挂客户端工具。 */
  clientInventory: 'client_inventory'
} as const

/**
 * 服务端要求客户端实现的内置工具名。与 chengzi-agent-server
 * internal/agentdef/coding_tools.go 的 CodingToolNames 一一对应。
 *
 * client_inventory 只上报这些：服务端 handler.sanitizeInventory 也只认这些，
 * 其余名字会被丢弃并打日志。用户/插件的可见性由包同步与能力库负责，不走清单。
 */
export const CLIENT_TOOL_NAMES = [
  'read',
  'write',
  'edit',
  'rm',
  'grep',
  'find',
  'shell_exec',
  'bash_output',
  'kill_shell',
  'write_stdin',
  'webfetch'
] as const

/** 本机工具清单上报载荷。与 protocol.ClientInventoryPayload 对齐。 */
export interface ClientInventoryPayload {
  /**
   * 本机实现了哪些客户端执行类工具。只带名字：服务的 InventoryTool 虽然
   * 还声明了 source / packageId / version，但没有任何读取点，多发只是噪音。
   */
  tools: { name: string }[]
  /** 运行环境；旧客户端不带这三个字段。 */
  os?: string
  osVersion?: string
  arch?: string
}

/**
 * 从本机可用工具名里挑出客户端执行类工具，去重并保持顺序。
 * 用「服务端定义的名单」做白名单，而不是过滤 source：插件和用户目录里的同名
 * 文件不会顶掉内置工具（见 jsTool.inspectJsTools 的同名先到先得），按名单判定最准。
 */
export function clientToolNamesOf(available: readonly string[]): string[] {
  const wanted = new Set<string>(CLIENT_TOOL_NAMES)
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of available) {
    const name = String(item ?? '')
      .trim()
      .toLowerCase()
    if (!name || !wanted.has(name) || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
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
