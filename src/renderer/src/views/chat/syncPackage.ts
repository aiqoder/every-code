import { packageSyncBody, syncPackage } from '@/api/packages'
import type { LoopPackage } from '@shared/loop'

/**
 * 把已安装插件同步成服务器上的智能体。
 *
 * 走 POST /api/packages/sync：服务端按 packageId 定位记录，包自带工具落成
 * origin=package 的库条目；内置工具（read/edit 这类）由服务端「全局工具库」
 * 统一提供给所有智能体，不再随包同步选装名单。
 *
 * 幂等，重复同步不产生副本，因此客户端不再比对名字、维护 slug 或合并工具数组。
 *
 * 返回服务端智能体主键，供本机记录 remoteId 使用。
 */
export async function syncPackageAgent(pkg: LoopPackage): Promise<number> {
  const res = await syncPackage(packageSyncBody(pkg))
  return res.agentDbId
}
