import request from '@/utils/request'
import { ensureClientId } from '@/lib/clientId'
import { packageSyncBody, type PackageSyncBody } from '@shared/packageSync'

export { packageSyncBody, type PackageSyncBody }

/**
 * 服务端预定义工具清单。定义（名称/参数/执行方）在服务端，
 * 实现分两种：executor=server 服务端进程内跑，executor=client 由本机执行。
 */
export interface PredefinedTool {
  name: string
  displayName: string
  description: string
  executor: 'server' | 'client'
  parameters: Record<string, unknown>
  defaultSelected: boolean
  disabled: boolean
}

export async function listPredefinedTools(): Promise<PredefinedTool[]> {
  const data = (await request.get('/tools/predefined')) as { list?: PredefinedTool[] } | null
  return Array.isArray(data?.list) ? data.list : []
}

export interface PackageSyncResult {
  agentDbId: number
  agentId: string
  toolIds: number[]
  skillIds: number[]
  predefinedToolIds: number[]
  /** 服务端不认识的选装名，通常意味着服务端版本偏旧。 */
  unknownPredefined: string[]
}

/**
 * 幂等同步一个插件包。服务端按 packageId 定位智能体与包私有库条目，
 * 反复提交不产生副本；选装的预定义工具只建立绑定，不复制条目。
 */
export async function syncPackage(body: PackageSyncBody): Promise<PackageSyncResult> {
  // 包私有工具归属本机客户端，避免出现在其它客户端的工具库。
  const data = (await request.post('/packages/sync', {
    ...body,
    clientId: ensureClientId()
  })) as Partial<PackageSyncResult> | null
  if (!data || typeof data.agentDbId !== 'number' || data.agentDbId === 0) {
    throw new Error('同步插件后没有返回智能体编号')
  }
  return {
    agentDbId: data.agentDbId,
    agentId: data.agentId ?? '',
    toolIds: Array.isArray(data.toolIds) ? data.toolIds : [],
    skillIds: Array.isArray(data.skillIds) ? data.skillIds : [],
    predefinedToolIds: Array.isArray(data.predefinedToolIds) ? data.predefinedToolIds : [],
    unknownPredefined: Array.isArray(data.unknownPredefined) ? data.unknownPredefined : []
  }
}

/** 卸载插件在服务端的投影：包智能体、包私有工具与相关绑定。 */
export function removePackage(packageId: string): Promise<unknown> {
  return request.delete(`/packages/${encodeURIComponent(packageId)}`)
}
