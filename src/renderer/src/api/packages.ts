import request from '@/utils/request'
import { ensureClientId } from '@/lib/clientId'
import { packageSyncBody, type PackageSyncBody } from '@shared/packageSync'

export { packageSyncBody, type PackageSyncBody }

export interface PackageSyncResult {
  agentDbId: number
  agentId: string
  toolIds: number[]
  skillIds: number[]
}

/**
 * 幂等同步一个插件包。服务端按 packageId 定位智能体与包私有库条目，
 * 反复提交不产生副本；内置工具由服务端全局工具库统一挂载，同步体不携带名单。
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
    skillIds: Array.isArray(data.skillIds) ? data.skillIds : []
  }
}

/** 卸载插件在服务端的投影：包智能体、包私有工具与相关绑定。 */
export function removePackage(packageId: string): Promise<unknown> {
  return request.delete(`/packages/${encodeURIComponent(packageId)}`)
}
