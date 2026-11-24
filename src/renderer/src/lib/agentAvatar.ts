import type { AgentItem } from '@/api/catalog'
import type { LoopPackage } from '@shared/loop'

/**
 * 智能体头像对齐。
 *
 * 服务端的 `agent.avatar` 经常是空串：插件包同步时刻意不上传 data URI（字段长度有限），
 * 头像只存在于包内文件里。能力中心直接渲染包头像，聊天框读服务端列表就会退化成
 * 首字母占位，两边看起来不是同一个智能体。
 *
 * 这里用 `package.remoteId ↔ agent.id` 的绑定关系把本机包头像接回服务端列表，
 * 包内有头像时以包为准，保证聊天框与能力中心显示同一张图。
 */
export function withPackageAvatars(agents: AgentItem[], packages: LoopPackage[]): AgentItem[] {
  const byRemoteId = new Map<number, string>()
  for (const pkg of packages) {
    if (pkg.remoteId == null || !pkg.avatar) continue
    byRemoteId.set(pkg.remoteId, pkg.avatar)
  }
  if (!byRemoteId.size) return agents

  let changed = false
  const merged = agents.map((agent) => {
    const avatar = byRemoteId.get(agent.id)
    if (!avatar || avatar === agent.avatar) return agent
    changed = true
    return { ...agent, avatar }
  })
  return changed ? merged : agents
}

/** 读本机插件包，补齐服务端智能体列表的头像；拿不到包时原样返回。 */
export async function fillLocalAgentAvatars(agents: AgentItem[]): Promise<AgentItem[]> {
  if (!agents.length) return agents
  try {
    const home = await window.api?.loop?.listAgentHome?.()
    const packages = home?.packages
    if (!Array.isArray(packages)) return agents
    return withPackageAvatars(agents, packages)
  } catch {
    return agents
  }
}
