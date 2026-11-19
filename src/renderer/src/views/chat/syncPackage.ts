import {
  createAgent,
  getAgent,
  toAgentSaveBody,
  updateAgent,
  type AgentDetail,
  type AgentSaveBody,
  type AgentSkillInput,
  type AgentToolInput
} from '@/api/agents'
import { listAgents } from '@/api/catalog'
import type { LoopPackage } from '@shared/loop'

/** 把已安装插件同步成服务器上的智能体。技能和工具都走 websocket，由这台电脑执行。 */
export async function syncPackageAgent(pkg: LoopPackage): Promise<number> {
  if (pkg.remoteId) {
    try {
      const current = await getAgent(pkg.remoteId)
      // 编号是本机的：换账号或换服务器后可能指向别人的智能体，这时不能再改它。
      if (ownsPackage(current, pkg)) {
        await updateAgent(pkg.remoteId, mergePackage(current, pkg))
        return pkg.remoteId
      }
    } catch (err) {
      // 明确的「不存在 / 无权限」当作过期编号，重新建一个；网络错误仍然抛出，
      // 避免一次断网就在服务器上多出一个副本。
      if (!isStaleRemote(err)) throw err
    }
  }
  const existing = await findBySlug(packageAgentSlug(pkg))
  // 查不清服务器上有没有同名智能体时不新建，宁可本次同步失败。
  if (existing.state === 'unknown') throw existing.error
  if (existing.state === 'found') {
    await updateAgent(existing.agent.id, mergePackage(existing.agent, pkg))
    return existing.agent.id
  }
  const created = await createAgent(freshBody(pkg))
  if (!created.id) throw new Error('创建智能体后没有返回编号')
  return created.id
}

type SlugLookup =
  | { state: 'found'; agent: AgentDetail }
  | { state: 'missing' }
  | { state: 'unknown'; error: unknown }

/** 服务器上按标识找智能体。只有确认不存在才返回 missing，断网等失败返回 unknown。 */
async function findBySlug(slug: string): Promise<SlugLookup> {
  let found: { id: number } | undefined
  try {
    const agents = await listAgents()
    // 全局智能体归管理员维护，不能当成这个包同步过的记录去改写。
    found = agents.find((item) => !item.isGlobal && item.agentId && item.agentId === slug)
    if (!found) return { state: 'missing' }
  } catch (err) {
    return isStaleRemote(err) ? { state: 'missing' } : { state: 'unknown', error: err }
  }
  try {
    return { state: 'found', agent: await getAgent(found.id) }
  } catch (err) {
    return isStaleRemote(err) ? { state: 'missing' } : { state: 'unknown', error: err }
  }
}

/**
 * 服务端记录来自这个包：标识相同；或老记录没写标识但名称相同。
 * 有标识但名称相同时不算——换服务器后编号可能落到当前用户的另一个智能体上。
 */
function ownsPackage(current: AgentDetail, pkg: LoopPackage): boolean {
  const slug = (current.agentId || '').trim()
  if (!slug) return current.name === pkg.name
  return slug === packageAgentSlug(pkg)
}

function freshBody(pkg: LoopPackage): AgentSaveBody {
  return {
    agentId: packageAgentSlug(pkg),
    name: pkg.name,
    description: pkg.description,
    systemPrompt: pkg.systemPrompt,
    avatar: '',
    maxSteps: pkg.maxSteps,
    version: pkg.version,
    tools: toolInputs(pkg, []),
    skills: skillInputs(pkg)
  }
}

function mergePackage(current: AgentDetail, pkg: LoopPackage): AgentSaveBody {
  const body = toAgentSaveBody(current, [])
  if (!body.agentId.trim()) body.agentId = packageAgentSlug(pkg)
  body.name = pkg.name
  body.description = pkg.description
  body.systemPrompt = pkg.systemPrompt
  body.maxSteps = pkg.maxSteps
  body.version = pkg.version
  if (body.avatar.length > 1024) body.avatar = ''
  body.tools = mergeTools(body.tools, current, pkg)
  const names = new Set(pkg.skills.map((skill) => skill.name))
  const marker = `/packages/${pkg.id}/`
  body.skills = [
    ...body.skills.filter((skill) => {
      const folder = skill.folder.replace(/\\/g, '/')
      return !folder.includes(marker) && !names.has(skill.name)
    }),
    ...skillInputs(pkg)
  ]
  return body
}

function toolInputs(pkg: LoopPackage, current: AgentDetail['tools']): AgentToolInput[] {
  return pkg.tools.map((tool) => {
    const prev = current.find(
      (item) => item.name === tool.name && (item.protocol ?? '').toLowerCase() === 'websocket'
    )
    return {
      id: typeof prev?.id === 'number' ? prev.id : 0,
      name: tool.name,
      description: tool.description,
      protocol: 'websocket',
      parameters: (tool.parameters ?? []).map((param) => ({
        name: param.name,
        paramType: param.type,
        description: param.description,
        isRequired: param.required,
        enumValue: '',
        defaultValue: '',
        itemType: '',
        children: []
      }))
    }
  })
}

/** 保留智能体上不与插件重名的 HTTP 工具，插件工具改为 websocket。 */
function mergeTools(
  kept: AgentToolInput[],
  current: AgentDetail,
  pkg: LoopPackage
): AgentToolInput[] {
  const names = new Set(pkg.tools.map((tool) => tool.name))
  return [
    ...kept.filter((tool) => tool.protocol.toLowerCase() === 'http' && !names.has(tool.name)),
    ...toolInputs(pkg, current.tools)
  ]
}

function skillInputs(pkg: LoopPackage): AgentSkillInput[] {
  return pkg.skills
    .filter((skill) => skill.name.trim() && skill.folder.trim())
    .map((skill) => ({
      id: 0,
      name: skill.name,
      description: skill.description,
      protocol: 'websocket',
      folder: skill.folder
    }))
}

function isMissing(err: unknown): boolean {
  return err instanceof Error && err.message.includes('不存在')
}

/**
 * 换账号、换服务器后，本机记录的 remoteId 可能已不可用。只有明确的「不存在 / 无权限」
 * 才算过期；断网等临时错误不能当成过期，否则每次断网都会重复建智能体。
 */
function isStaleRemote(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const text = err.message.toLowerCase()
  return (
    isMissing(err) ||
    /(无权限|没有权限|not found|forbidden|unauthorized|permission)/.test(text) ||
    /\b(403|404)\b/.test(text)
  )
}

const agentIdPattern = /^[A-Za-z]+(-[A-Za-z]+)*$/

/** 插件 id 转成服务端接受的标识：非字母收成中划线，数字丢掉。 */
function packageAgentSlug(pkg: { id: string; name: string }): string {
  return slugFrom(pkg.id) || slugFrom(pkg.name) || 'agent'
}

function slugFrom(raw: string): string {
  const trimmed = raw.trim()
  if (agentIdPattern.test(trimmed) && trimmed.length <= 64) return trimmed
  const parts = trimmed.split(/[^A-Za-z]+/).filter((part) => part.length > 0)
  let slug = parts.join('-')
  if (slug.length > 64) slug = slug.slice(0, 64).replace(/-+$/, '')
  return agentIdPattern.test(slug) ? slug : ''
}
