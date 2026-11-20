/**
 * 插件包同步请求体的纯映射。与 chengzi-agent-server agent.PackageSyncReq 对齐。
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
  maxSteps: number
  tools: { name: string; description: string; parameters: PackageSyncParam[] }[]
  skills: { name: string; description: string; folder: string }[]
  /**
   * 选装的服务端预定义工具名。
   * 省略 = 交服务端用默认名单；空数组 = 一个都不装。两者语义不同，不能互相替代。
   */
  predefinedTools?: string[]
}

/** 把本机插件视图转成同步请求体。 */
export function packageSyncBody(pkg: LoopPackage): PackageSyncBody {
  const body: PackageSyncBody = {
    packageId: pkg.id,
    packageVersion: pkg.version,
    name: pkg.name,
    description: pkg.description,
    systemPrompt: pkg.systemPrompt,
    // 头像走包内文件，服务端字段长度有限，这里不上传 data URI。
    avatar: '',
    maxSteps: pkg.maxSteps,
    tools: pkg.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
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
  if (pkg.predefinedTools !== undefined) {
    body.predefinedTools = pkg.predefinedTools
  }
  return body
}
