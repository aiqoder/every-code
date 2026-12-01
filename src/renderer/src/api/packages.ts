import { ensureClientId } from '@/lib/clientId'
import { sdkCall } from '@/lib/sdk'
import {
  agentSyncInput,
  packageSkillNames,
  packageToolNames,
  skillSyncInputs,
  toolSyncInputs
} from '@shared/packageSync'
import type { LoopPackage } from '@shared/loop'

/**
 * 插件包 → 服务端投影，全部走控制台同款 REST 接口：
 * - 智能体：GET /agents?clientId= 按 agentId 命中后 PUT/POST /agents；
 * - 包自有工具：GET /library/tools?clientId= 命中后 PUT/POST /library/tools；
 * - 包自有技能：GET /library/skills?clientId= 命中后 PUT/POST /library/skills；
 * - 绑定：最后再 PUT 一次智能体带全量 toolIds/skillIds（替换语义）。
 *
 * 服务端没有包的概念，条目都按 (用户, 本机客户端, name) 归属；幂等性由
 * 「列表内按名字命中就更新、否则创建」保证。
 */

/** 同步一个插件包，返回服务端智能体主键（本机 remoteId）。 */
export async function syncPackageAgent(pkg: LoopPackage): Promise<number> {
  const clientId = ensureClientId()
  if (!clientId) throw new Error('本机客户端标识未就绪，无法同步')
  const agentInput = agentSyncInput(pkg, clientId)

  const agents = await sdkCall((client) => client.agents.list(clientId))
  const hit = agents.find((agent) => agent.agentId === agentInput.agentId)
  const saved = hit
    ? await sdkCall((client) => client.agents.update(hit.id, agentInput), { method: 'write' })
    : await sdkCall((client) => client.agents.create(agentInput), { method: 'write' })

  const toolIds = await upsertPackageTools(pkg, clientId)
  const skillIds = await upsertPackageSkills(pkg, clientId)

  // 绑定全量替换：包升级后少了的工具/技能会被自动解绑。
  await sdkCall(
    (client) => client.agents.update(saved.id, { ...agentInput, toolIds, skillIds }),
    { method: 'write' }
  )
  return saved.id
}

/** 只登记本客户端的条目；与共享库（clientId=''）同名时各自独立，互不影响。 */
async function upsertPackageTools(pkg: LoopPackage, clientId: string): Promise<number[]> {
  const inputs = toolSyncInputs(pkg, clientId)
  if (!inputs.length) return []
  const existing = await sdkCall((client) => client.tools.list({ clientId }))
  const mine = new Map(existing.filter((t) => (t.clientId ?? '') === clientId).map((t) => [t.name, t.id]))
  const ids: number[] = []
  for (const input of inputs) {
    const id = mine.get(input.name)
    if (id != null) {
      await sdkCall((client) => client.tools.update(id, input), { method: 'write' })
      ids.push(id)
    } else {
      const created = await sdkCall((client) => client.tools.create(input), { method: 'write' })
      ids.push(created.id)
    }
  }
  return ids
}

async function upsertPackageSkills(pkg: LoopPackage, clientId: string): Promise<number[]> {
  const inputs = skillSyncInputs(pkg, clientId)
  if (!inputs.length) return []
  const existing = await sdkCall((client) => client.skills.list({ clientId }))
  const mine = new Map(
    existing.filter((s) => (s.clientId ?? '') === clientId).map((s) => [s.name, s.id])
  )
  const ids: number[] = []
  for (const input of inputs) {
    const id = mine.get(input.name)
    if (id != null) {
      await sdkCall((client) => client.skills.update(id, input), { method: 'write' })
      ids.push(id)
    } else {
      const created = await sdkCall((client) => client.skills.create(input), { method: 'write' })
      ids.push(created.id)
    }
  }
  return ids
}

/**
 * 卸载插件在服务端的投影。顺序：
 * 1) 删包智能体（其工具/技能绑定随之清理）；
 * 2) 按包清单删本客户端的工具/技能库条目。
 *
 * 有条目仍被其它智能体绑定时服务端会拒绝删除并抛错，本机卸载随之中止，
 * 由调用方提示用户（不静默清绑定）。
 */
export async function removePackage(pkg: LoopPackage): Promise<void> {
  const clientId = ensureClientId()
  if (!clientId) throw new Error('本机客户端标识未就绪，无法清理服务端数据')

  const agents = await sdkCall((client) => client.agents.list(clientId))
  for (const agent of agents) {
    if (agent.agentId === pkg.id) {
      await sdkCall((client) => client.agents.remove(agent.id), { method: 'write' })
    }
  }

  const toolNames = new Set(packageToolNames(pkg))
  if (toolNames.size) {
    const tools = await sdkCall((client) => client.tools.list({ clientId }))
    for (const tool of tools) {
      if ((tool.clientId ?? '') !== clientId || !toolNames.has(tool.name)) continue
      await sdkCall((client) => client.tools.remove(tool.id), { method: 'write' })
    }
  }

  const skillNames = new Set(packageSkillNames(pkg))
  if (skillNames.size) {
    const skills = await sdkCall((client) => client.skills.list({ clientId }))
    for (const skill of skills) {
      if ((skill.clientId ?? '') !== clientId || !skillNames.has(skill.name)) continue
      await sdkCall((client) => client.skills.remove(skill.id), { method: 'write' })
    }
  }
}
