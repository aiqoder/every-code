/**
 * 插件包 → 控制台同款接口的请求体映射。
 *
 * 服务端不再有 packages/sync 专属接口：智能体走 /agents CRUD，
 * 包自带工具/技能走 /library/tools、/library/skills CRUD，客户端自己做幂等 upsert。
 * cpk 的概念只存在于客户端；服务端不区分来源，条目都按 (user, client, name) 归属。
 *
 * 放在 shared 里是为了能脱离渲染进程环境做回归测试。
 */
import type { LoopPackage, LoopPackageToolParam } from './loop'

/** 对齐 SDK 的 SaveAgentInput / LibraryToolInput / LibrarySkillInput。 */

export interface AgentSyncInput {
  agentId: string
  clientId: string
  name: string
  description: string
  systemPrompt: string
  avatar: string
  version: string
}

export interface ParamSyncInput {
  name: string
  paramType: string
  description: string
  isRequired: boolean
  children?: never[]
}

export interface ToolSyncInput {
  name: string
  description: string
  protocol: 'websocket'
  parameters: ParamSyncInput[]
  clientId: string
}

export interface SkillSyncInput {
  name: string
  description: string
  protocol: 'websocket'
  folder: string
  clientId: string
}

/** 包身份即智能体 ID；头像走包内文件，服务端字段长度有限，不上传 data URI。 */
export function agentSyncInput(pkg: LoopPackage, clientId: string): AgentSyncInput {
  return {
    agentId: pkg.id,
    clientId,
    name: pkg.name,
    description: pkg.description,
    systemPrompt: pkg.systemPrompt,
    avatar: '',
    version: pkg.version
  }
}

/** 包自带工具。协议固定 websocket，执行方是本机客户端。 */
export function toolSyncInputs(pkg: LoopPackage, clientId: string): ToolSyncInput[] {
  return pkg.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    protocol: 'websocket' as const,
    clientId,
    parameters: (tool.parameters ?? []).map((param: LoopPackageToolParam) => ({
      name: param.name,
      paramType: param.type,
      description: param.description,
      isRequired: param.required
    }))
  }))
}

/** 包自带技能。folder 是客户端上的绝对路径。 */
export function skillSyncInputs(pkg: LoopPackage, clientId: string): SkillSyncInput[] {
  const seen = new Set<string>()
  const out: SkillSyncInput[] = []
  for (const skill of pkg.skills) {
    const name = skill.name.trim()
    const folder = skill.folder.trim()
    if (!name || !folder || seen.has(folder)) continue
    seen.add(folder)
    out.push({
      name,
      description: skill.description,
      protocol: 'websocket',
      folder,
      clientId
    })
  }
  return out
}

/** 包声明的全部工具名，卸载时按它定位服务端条目。 */
export function packageToolNames(pkg: LoopPackage): string[] {
  return pkg.tools.map((tool) => tool.name)
}

/** 包声明的全部技能名（按目录去重）。 */
export function packageSkillNames(pkg: LoopPackage): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const skill of pkg.skills) {
    const name = skill.name.trim()
    const folder = skill.folder.trim()
    if (!name || !folder || seen.has(folder)) continue
    seen.add(folder)
    out.push(name)
  }
  return out
}
