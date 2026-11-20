import { packageSyncBody, syncPackage } from '@/api/packages'
import type { LoopPackage } from '@shared/loop'

/**
 * 把已安装插件同步成服务器上的智能体。
 *
 * 走 POST /api/packages/sync：服务端按 packageId 定位记录，包自带工具落成
 * origin=package 的库条目，选装的服务端预定义工具（read/edit 这类）只建立绑定。
 * 幂等，重复同步不产生副本，因此客户端不再比对名字、维护 slug 或合并工具数组。
 *
 * 返回服务端智能体主键，供本机记录 remoteId 使用。
 */
export async function syncPackageAgent(pkg: LoopPackage): Promise<number> {
  const res = await syncPackage(packageSyncBody(pkg))
  if (res.unknownPredefined.length > 0) {
    // 不阻断同步：其余工具与技能已经可用，只是这几个选装项服务端还不认识。
    console.warn(
      `[package] ${pkg.id} 选装的服务端工具不存在，可能需要升级服务端: ${res.unknownPredefined.join(', ')}`
    )
  }
  return res.agentDbId
}
