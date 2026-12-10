import type { StoreVersion } from 'chengzi-agent-sdk'
import { downloadStorePackage } from '@/api/store'
import { installAgentPackageBytes, type PackageInstallOutcome } from '@/api/packages'

/**
 * 装一个商店版本：渲染层下载（带 api_key），主进程按服务端给的 sha256 校验后解包安装。
 * 安装只换 packages/<id>/<version>，随后登记服务端智能体与能力绑定。
 */
export async function installStoreVersion(
  slug: string,
  version: StoreVersion
): Promise<PackageInstallOutcome> {
  if (!window.api?.local?.installPackageBytes) throw new Error('商店安装只能在桌面端使用')
  const base64 = await downloadStorePackage(slug, version.version)
  return installAgentPackageBytes(base64, `${slug}-${version.version}.cpk`, version.sha256)
}
