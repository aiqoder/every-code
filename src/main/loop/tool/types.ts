/** 工具运行上下文。只有宿主构造，工具只读。 */
export interface ToolRunContext {
  /** 本次调用的工作目录。 */
  workspace: string
  /** 本机登录态环境变量；内置工具也可见。 */
  env: Record<string, string>
  /** 本次调用的智能体编号。 */
  agentId: string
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
  run(args: Record<string, unknown>, ctx: ToolRunContext): Promise<unknown> | unknown
}
