import type { ConnectorCatalog } from '@shared/local'
import { mcpServerSyncPlans, skillSyncInputs, toolSyncInputs } from '@shared/sync'
import { ensureClientId } from '@/lib/clientId'
import { sdkCall } from '@/lib/sdk'
import { listServerMcpServers, listServerSkills, listServerTools } from '@/api/library'

/** 一次同步的结果：页面顶部给出新增/更新/失败数量。 */
export interface SyncResult {
  created: number
  updated: number
  deleted: number
  failed: number
  errors: string[]
}

function empty(): SyncResult {
  return { created: 0, updated: 0, deleted: 0, failed: 0, errors: [] }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function localClientId(): Promise<string> {
  const id = ensureClientId()
  if (!id) throw new Error('本机客户端标识未就绪，无法同步')
  return id
}

/** 把 <数据根>/tools 下的工具登记到服务端工具库（按 name upsert）。 */
export async function syncTools(): Promise<SyncResult> {
  const clientId = await localClientId()
  const library = await window.api.local.library()
  const result = empty()
  for (const item of library.tools) {
    if (item.error) result.errors.push(`${item.id}.js：${item.error}`)
  }
  const inputs = toolSyncInputs(library.tools, clientId)
  if (!inputs.length) return result

  const existing = await listServerTools()
  const mine = new Map(
    existing
      .filter((item) => (item.clientId ?? '') === clientId)
      .map((item) => [item.name, item.id])
  )
  for (const input of inputs) {
    try {
      const id = mine.get(input.name)
      if (id != null) {
        await sdkCall((client) => client.tools.update(id, input), { method: 'write' })
        result.updated += 1
      } else {
        const created = await sdkCall((client) => client.tools.create(input), { method: 'write' })
        mine.set(input.name, created.id)
        result.created += 1
      }
    } catch (err) {
      result.failed += 1
      result.errors.push(`工具 ${input.name}：${errorText(err)}`)
    }
  }
  return result
}

/** 把 <数据根>/skills 下的技能登记到服务端技能库（按 name upsert）。 */
export async function syncSkills(): Promise<SyncResult> {
  const clientId = await localClientId()
  const library = await window.api.local.library()
  const result = empty()
  for (const item of library.skills) {
    if (item.error) result.errors.push(`${item.id}：${item.error}`)
  }
  const inputs = skillSyncInputs(library.skills, clientId)
  if (!inputs.length) return result

  const existing = await listServerSkills()
  const mine = new Map(
    existing
      .filter((item) => (item.clientId ?? '') === clientId)
      .map((item) => [item.name, item.id])
  )
  for (const input of inputs) {
    try {
      const id = mine.get(input.name)
      if (id != null) {
        await sdkCall((client) => client.skills.update(id, input), { method: 'write' })
        result.updated += 1
      } else {
        const created = await sdkCall((client) => client.skills.create(input), { method: 'write' })
        mine.set(input.name, created.id)
        result.created += 1
      }
    } catch (err) {
      result.failed += 1
      result.errors.push(`技能 ${input.name}：${errorText(err)}`)
    }
  }
  return result
}

/**
 * 连接本机 MCP、登记服务端 Server、回传工具目录。
 * 服务端 slug 可能由名称派生，与本机文件名不同；登记映射供执行时路由。
 */
export async function syncMcp(force = false): Promise<SyncResult> {
  const clientId = await localClientId()
  const library = await window.api.local.library()
  const result = empty()
  for (const item of library.mcp) {
    if (item.error) result.errors.push(`${item.slug}.json：${item.error}`)
  }

  const connected = await window.api.local.syncMcp(force)
  const catalogs: Record<string, ConnectorCatalog> = {}
  for (const catalog of connected) catalogs[catalog.slug] = catalog
  for (const catalog of connected) {
    if (catalog.status === 'error') result.errors.push(`${catalog.slug}：${catalog.error}`)
  }

  const plans = mcpServerSyncPlans(library.mcp, catalogs, clientId)

  const servers = await listServerMcpServers()
  const mine = servers.filter((server) => (server.clientId ?? '') === clientId)
  const claimed = new Set<number>()
  const aliases: Record<string, string> = {}

  for (const plan of plans) {
    try {
      const hit =
        mine.find((server) => server.slug === plan.input.slug && !claimed.has(server.id)) ??
        mine.find((server) => server.name === plan.input.name && !claimed.has(server.id))
      const saved = hit
        ? await sdkCall((client) => client.mcpServers.update(hit.id, plan.input), {
            method: 'write'
          })
        : await sdkCall((client) => client.mcpServers.create(plan.input), { method: 'write' })
      claimed.add(saved.id)
      if (hit) result.updated += 1
      else result.created += 1
      if (saved.slug && saved.slug !== plan.slug) aliases[saved.slug] = plan.slug
      if (plan.catalog) {
        await sdkCall(
          (client) =>
            client.mcpServers.reportCatalog(saved.id, {
              tools: plan.catalog!.tools,
              error: plan.catalog!.error
            }),
          { method: 'write' }
        )
      }
    } catch (err) {
      result.failed += 1
      result.errors.push(`连接器 ${plan.input.name || plan.slug}：${errorText(err)}`)
    }
  }

  // 本机已删除（或改名）的配置：对应 Server 连同工具目录、智能体绑定一起清掉。
  // 以本机文件清单为准，别名/派生 slug 也能按 name 对上，避免误删。
  const localSlugs = new Set(library.mcp.map((item) => item.slug))
  const localNames = new Set(library.mcp.map((item) => item.name))
  for (const server of mine) {
    if (claimed.has(server.id)) continue
    if (localSlugs.has(server.slug) || localNames.has(server.name)) continue
    try {
      await sdkCall((client) => client.mcpServers.remove(server.id), { method: 'write' })
      result.deleted += 1
    } catch (err) {
      result.failed += 1
      result.errors.push(`清理连接器 ${server.name || server.slug}：${errorText(err)}`)
    }
  }

  if (Object.keys(aliases).length) {
    await window.api.local.saveAliases(aliases).catch(() => undefined)
  }
  return result
}
