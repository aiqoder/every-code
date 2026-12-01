import { ensureClientId } from '@/lib/clientId'
import { sdkCall } from '@/lib/sdk'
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
export function syncPackage(body: PackageSyncBody): Promise<PackageSyncResult> {
  // 包私有工具归属本机客户端，避免出现在其它客户端的工具库。
  return sdkCall((client) => client.packages.sync({ ...body, clientId: ensureClientId() }), {
    method: 'write'
  })
}

/** 卸载插件在服务端的投影：包智能体、包私有工具与相关绑定。 */
export function removePackage(packageId: string): Promise<unknown> {
  return sdkCall((client) => client.packages.remove(packageId), { method: 'write' })
}
