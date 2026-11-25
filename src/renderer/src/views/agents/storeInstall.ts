import type { LoopPackage } from '@shared/loop'
import type { StoreVersion } from '@shared/capability'
import { downloadStorePackage } from '@/api/store'

/**
 * 装一个商店版本：渲染层下载（带 api_key），主进程按服务端给的 sha256 校验后解包安装。
 * 安装只换 packages/<id>/<version>；agents/<id>/ 里的绑定与配置不受影响。
 */
export async function installStoreVersion(
  slug: string,
  version: StoreVersion
): Promise<LoopPackage> {
  const api = window.api?.capability
  if (!api?.installStore) throw new Error('商店安装只能在桌面端使用')
  const base64 = await downloadStorePackage(slug, version.version)
  return api.installStore(base64, version.sha256)
}
