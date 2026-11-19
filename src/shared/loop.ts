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
  skills: LoopPackageSkill[]
  tools: LoopPackageTool[]
  /** 包内带 ui/index.html：有自定义配置界面。 */
  hasUi: boolean
  /** 本机已保存过配置值。是否填全由插件界面自己判断。 */
  configured: boolean
  installDir: string
  /** 随软件打包的内置智能体：不能卸载、不能用安装包覆盖，随软件升级。 */
  builtin: boolean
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
  error: 'error'
} as const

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
