/** 工具运行上下文。只有宿主构造，工具只读。 */
export interface ToolRunContext {
  /** 本次调用的工作目录。 */
  workspace: string
  /** 本机登录态环境变量；内置工具也可见。 */
  env: Record<string, string>
  /** 本次调用的智能体编号。 */
  agentId: string
  /** 本次工具调用的 id（服务端发起的那次调用），用来把工具行锚定到时间轴上的卡片。 */
  toolCallId?: string
  /** 旧字段，保留给已有用户工具；现在始终为空字符串。 */
  packageDir: string
}

export interface JsToolParam {
  name: string
  type: string
  description: string
  required: boolean
}

export type ToolSource = 'builtin' | 'user'

/**
 * 内置工具的定义。随主进程一起编译进 out/main，不读磁盘、不 require 外部文件。
 * 用户工具仍是运行期加载的 CommonJS，定义结构保持一致。
 */
export interface BuiltinToolDefinition {
  name: string
  /** 工具定义版本。改了参数/语义就升版本，服务端全局工具库按 name + version 匹配实现。 */
  version: string
  description: string
  parameters: JsToolParam[]
  /**
   * 本工具自己的执行上限（毫秒）。不给就按宿主的默认 150 秒。
   * 长时间等待外部结果的工具（如前台等命令跑完的 shell_exec）要显式放宽，
   * 否则宿主的默认超时会把还没跑完的调用当成失败。
   */
  timeoutMs?: number
  /**
   * 长驻工具：执行期间会等别的工具跑（如浏览器脚本里再调一次工具）。
   * 这类工具不占宿主的运行时环境锁，否则后来的工具会全排在它后面。
   */
  longRunning?: boolean
  run(args: Record<string, unknown>, ctx: ToolRunContext): Promise<unknown> | unknown
}
