import type { AgentView, SaveAgentInput } from 'chengzi-agent-sdk'
import type { AgentPackageInstallResult } from '@shared/local'
import {
  createAgent,
  listVisibleAgents,
  removeAgent,
  updateAgent,
  uploadAgentAvatar
} from '@/api/agents'
import { listServerSkills, listServerTools } from '@/api/library'
import { syncSkills, syncTools } from '@/api/sync'
import { ensureClientId } from '@/lib/clientId'

/**
 * 安装包 = 落盘 + 同步 + 建智能体，三步要么都成，要么把已落盘的文件撤掉。
 * 服务端部分失败时不能只留下半套工具和技能，否则用户会看到一堆孤立条目。
 */

export interface PackageInstallOutcome {
  agent: AgentView
  created: boolean
  warnings: string[]
}

export async function installAgentPackage(): Promise<PackageInstallOutcome | null> {
  const result = await window.api.local.installPackage()
  if (!result) return null
  return registerInstalled(result)
}

/** 按文件路径安装：窗口拖入 .cpk/.agent 时走这里。 */
export async function installAgentPackageFile(file: string): Promise<PackageInstallOutcome> {
  return registerInstalled(await window.api.local.installPackageFile(file))
}

/** 按字节安装：商店下载的 base64，sha256 由商店版本记录提供。 */
export async function installAgentPackageBytes(
  base64: string,
  source: string,
  sha256?: string
): Promise<PackageInstallOutcome> {
  return registerInstalled(await window.api.local.installPackageBytes(base64, source, sha256))
}

/** 落盘成功后的服务端注册；失败时把本机文件撤掉，避免半套能力残留。 */
async function registerInstalled(
  result: AgentPackageInstallResult
): Promise<PackageInstallOutcome> {
  try {
    return await registerPackage(result)
  } catch (err) {
    await window.api.local.uninstallPackage(result.id).catch(() => undefined)
    throw err
  }
}

async function registerPackage(result: AgentPackageInstallResult): Promise<PackageInstallOutcome> {
  const clientId = ensureClientId()
  if (!clientId) throw new Error('本机客户端标识未就绪，无法注册智能体')

  const warnings = [...result.warnings]
  let syncErrors = 0
  for (const sync of [syncTools, syncSkills]) {
    try {
      const outcome = await sync()
      syncErrors += outcome.failed
      warnings.push(...outcome.errors.slice(0, 5))
    } catch (err) {
      throw new Error(`同步能力到服务端失败：${textOf(err)}`, { cause: err })
    }
  }

  const [tools, skills] = await Promise.all([listServerTools(), listServerSkills()])
  const toolIds: number[] = []
  for (const tool of result.tools) {
    const hit = tools.find((item) => item.name === tool.name && (item.clientId ?? '') === clientId)
    if (hit) toolIds.push(hit.id)
    else warnings.push(`工具 ${tool.name} 没有同步成功，安装后需要手动绑定`)
  }
  const skillIds: number[] = []
  for (const skill of result.skills) {
    const hit = skills.find(
      (item) => item.name === skill.name && (item.clientId ?? '') === clientId
    )
    if (hit) skillIds.push(hit.id)
    else warnings.push(`技能 ${skill.name} 没有同步成功，安装后需要手动绑定`)
  }
  if (syncErrors > 0) warnings.push(`有 ${syncErrors} 个能力同步失败，见工具/技能页的提示`)

  const input: SaveAgentInput = {
    agentId: result.id,
    clientId,
    name: result.name,
    description: result.description,
    systemPrompt: result.systemPrompt,
    avatar: result.avatar || '🤖',
    version: result.version,
    toolIds,
    skillIds
  }

  const visible = await listVisibleAgents()
  // 只认本机 clientId 名下的那一份；不碰共享条目（clientId=''）。
  // 共享条目是控制台建的、对所有设备可见，若在这里被「认领」成某台机器的绑定，
  // 别的电脑就会看到指向这台机器绝对路径的技能，表现为「智能体列表里混进别台电脑的配置」。
  // 本机没有就新建一条本机专属的（服务端唯一键是 user+client+agentId，与共享条目不冲突）。
  const existing = visible.find(
    (agent) => agent.agentId === result.id && (agent.clientId ?? '') === clientId
  )
  if (existing) {
    // 重装/升级：保留用户后来改过的名称、头像和提示词之外的绑定，只覆盖包内带来的部分。
    const agent = await updateAgent(existing.id, input)
    const synced = await syncPackageAvatar(agent, result.id, warnings)
    return { agent: synced, created: false, warnings }
  }
  const agent = await createAgent(input)
  const synced = await syncPackageAvatar(agent, result.id, warnings)
  return { agent: synced, created: true, warnings }
}

/**
 * 把包里的 icon.png 传到服务端当头像。
 *
 * 头像存在服务端而不是留在本机：同一个智能体换台电脑打开也要看到同一张图。
 * 上传失败不影响安装，只记一条提示，用户还可以在设置里手改。
 */
async function syncPackageAvatar(
  agent: AgentView,
  packageId: string,
  warnings: string[]
): Promise<AgentView> {
  const icon = await window.api?.local?.packageIcon(packageId).catch(() => null)
  if (!icon?.dataUrl) return agent
  try {
    return await uploadAgentAvatar(agent.id, dataUrlToBlob(icon.dataUrl, icon.mime))
  } catch (err) {
    warnings.push(`包自带头像没有上传成功：${textOf(err)}`)
    return agent
  }
}

/**
 * 删除智能体：服务端记录先删（服务端会顺手回收它独占的工具），
 * 如果这个智能体是安装包带来的，本机技能/工具/配置一起清掉，避免留下死条目。
 * 列表页和配置页都走这里，两边行为一致。
 */
export async function removeAgentAndPackage(serverId: number, agentId: string): Promise<void> {
  await removeAgent(serverId)
  const id = (agentId || '').trim()
  if (!id) return
  const packages = await window.api.local.listPackages()
  if (packages.some((item) => item.id === id)) {
    await window.api.local.uninstallPackage(id)
  }
}

/** 卸载：先删服务端智能体（服务端会顺手回收它独占的工具），再删本机文件。 */
export async function uninstallAgentPackage(id: string): Promise<void> {
  const clientId = ensureClientId()
  const existing = (await listVisibleAgents()).find(
    (agent) => agent.agentId === id && (agent.clientId ?? '') === clientId
  )
  if (existing) await removeAgent(existing.id)
  await window.api.local.uninstallPackage(id)
}

/** base64 → Blob。不走 fetch(data:)，渲染层的 connect-src 不放 data:。 */
function dataUrlToBlob(dataUrl: string, mime: string): Blob {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime || 'image/png' })
}

function textOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
