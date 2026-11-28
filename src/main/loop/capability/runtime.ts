import { existsSync, readdirSync } from 'fs'
import { join } from 'path'
import type { ConnectorCatalog, LocalAgentManifest } from '../../../shared/capability'
import type { McpServerConfig } from '../../../shared/loop'
import { builtinToolNames } from '../tool/builtin'
import { agentDir, agentsRoot, assertAgentId, capabilityDir } from '../package/paths'
import { packageView } from '../package/view'
import { readSkillMeta } from '../skill/meta'
import { describeToolFile } from '../tool/jsTool'
import { readBindings } from './bindings'
import { isValidSlug, readConnectorFile } from './connector'

/**
 * 把一个已安装的智能体解析成「本轮能用什么」：包自带的能力 + 用户绑定到它目录里的副本。
 * 解析结果只在发起对话时用一次，随请求带给服务端，不落库。
 *
 * 工具与技能只读磁盘，不做勾选状态判断——勾选的结果就是「目录里有没有副本」。
 */
export function resolveAgentRuntime(
  agentId: string,
  catalogs: Record<string, ConnectorCatalog> = {}
): LocalAgentManifest {
  const id = assertAgentId(agentId)
  const pkg = packageView(id)
  if (!pkg) throw new Error(`智能体未安装: ${id}`)
  const dir = agentDir(id)
  const bound = readBindings(id)

  const tools = [
    ...pkg.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      version: tool.version,
      parameters: tool.parameters
    }))
  ]
  const skillSeen = new Set(pkg.skills.map((skill) => skill.name))
  const skills = pkg.skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    folder: skill.folder
  }))

  const toolsDir = join(dir, 'tools')
  for (const name of listFiles(toolsDir)) {
    if (!name.endsWith('.js')) continue
    try {
      const def = describeToolFile(join(toolsDir, name))
      // 包自带的同名工具优先；被占用的副本只是文件在那里，不重复暴露。
      if (tools.some((tool) => tool.name === def.name)) continue
      tools.push({
        name: def.name,
        description: def.description,
        version: def.toolVersion,
        parameters: def.parameters
      })
    } catch {
      // 副本损坏：跳过，配置页会标出原因。
    }
  }
  const skillsDir = join(dir, 'skills')
  for (const name of listDirs(skillsDir)) {
    const folder = join(skillsDir, name)
    if (!existsSync(join(folder, 'SKILL.md')) || skillSeen.has(name)) continue
    const meta = readSkillMeta(join(folder, 'SKILL.md'))
    const skillName = meta.name || name
    if (skillSeen.has(skillName)) continue
    skillSeen.add(skillName)
    skills.push({ name: skillName, description: meta.description, folder })
  }

  const mcp: LocalAgentManifest['mcp'] = []
  const toolSeen = new Set<string>()
  for (const item of bound.bound.connectors) {
    const copy = join(dir, 'connectors', `${item.id}.json`)
    if (!existsSync(copy)) continue
    let enabled = true
    try {
      enabled = readConnectorFile(copy).enabled
    } catch {
      enabled = false
    }
    const catalog = catalogs[item.id]
    if (!enabled || !catalog || catalog.status !== 'connected') continue
    const allow = item.tools && item.tools.length > 0 ? new Set(item.tools) : undefined
    for (const tool of catalog.tools) {
      if (allow && !allow.has(tool.name)) continue
      if (toolSeen.has(tool.name)) continue
      toolSeen.add(tool.name)
      mcp.push({
        server: item.id,
        tool: tool.name,
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema
      })
    }
  }

  return {
    id,
    name: pkg.name,
    version: pkg.version,
    systemPrompt: pkg.systemPrompt,
    maxSteps: pkg.maxSteps,
    tools,
    // 内置工具是后台「全局工具库」在客户端的实现：随客户端发布、所有智能体固定全量可用，
    // 不再由包清单声明，也不记用户勾选。
    predefinedTools: builtinToolNames(),
    skills,
    mcp
  }
}

/**
 * 本机需要连接的全部连接器：能力中心原件 + 只剩副本的（原件已移除，绑定它的智能体还能用）。
 * 同一个 slug 以能力中心原件为准。
 */
export function collectConnectorConfigs(): McpServerConfig[] {
  const configs = new Map<string, McpServerConfig>()
  const add = (slug: string, file: string): void => {
    if (!isValidSlug(slug) || configs.has(slug)) return
    try {
      const config = readConnectorFile(file)
      configs.set(slug, {
        id: 0,
        slug,
        transport:
          config.transport === 'http' || config.transport === 'sse' ? config.transport : 'stdio',
        command: config.command,
        args: config.args,
        env: config.env,
        url: config.url,
        headers: config.headers,
        enabled: config.enabled
      })
    } catch {
      // 配置文件损坏：不连接，配置页会显示原因。
    }
  }
  const root = capabilityDir('connectors')
  for (const name of listFiles(root)) add(name.replace(/\.json$/i, ''), join(root, name))
  for (const agent of listDirs(agentsRoot())) {
    const dir = join(agentsRoot(), agent, 'connectors')
    for (const name of listFiles(dir)) add(name.replace(/\.json$/i, ''), join(dir, name))
  }
  return [...configs.values()]
}

function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}
