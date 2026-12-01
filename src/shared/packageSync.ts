/**
 * 插件包同步请求体的纯映射。与 chengzi-agent-server agent.PackageSyncReq 对齐。
 *
 * 只登记包自带的工具与技能；内置工具由服务端「全局工具库」统一提供给所有智能体，
 * 同步体不再携带任何内置工具名单。
 *
 * 放在 shared 里是为了能脱离 axios / 渲染进程环境做回归测试。
 */
import type { LoopPackage } from './loop'

export interface PackageSyncParam {
  name: string
  paramType: string
  description: string
  isRequired: boolean
  enumValue: string
  defaultValue: string
  itemType: string
  children: []
}

export interface PackageSyncBody {
  packageId: string
  packageVersion: string
  agentId?: string
  name: string
  description: string
  systemPrompt: string
  avatar: string
  tools: { name: string; description: string; version: string; parameters: PackageSyncParam[] }[]
  skills: { name: string; description: string; folder: string }[]
}

/**
 * 把本机插件视图转成同步请求体。
 * 单轮步数由 agent loop 代码内的默认值决定，同步体不再携带 maxSteps。
 */
export function packageSyncBody(pkg: LoopPackage): PackageSyncBody {
  const body: PackageSyncBody = {
    packageId: pkg.id,
    packageVersion: pkg.version,
    name: pkg.name,
    description: pkg.description,
    systemPrompt: pkg.systemPrompt,
    // 头像走包内文件，服务端字段长度有限，这里不上传 data URI。
    avatar: '',
    tools: pkg.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      // 工具定义版本；服务端落库后，调用时按 name + version 找到本机这份实现。
      // 缺省值与 shared/loop 的 DEFAULT_TOOL_VERSION 一致：这里不跨模块取值，
      // 保证本文件能被 node 直接加载做回归。
      version: tool.version || '1.0.0',
      parameters: (tool.parameters ?? []).map((param) => ({
        name: param.name,
        paramType: param.type,
        description: param.description,
        isRequired: param.required,
        enumValue: '',
        defaultValue: '',
        itemType: '',
        children: [] as []
      }))
    })),
    skills: pkg.skills
      .filter((skill) => skill.name.trim() && skill.folder.trim())
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        folder: skill.folder
      }))
  }
  return body
}
