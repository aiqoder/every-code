import type { StoreItem, StoreVersion } from '@shared/capability'
import { sdkCall } from '@/lib/sdk'

/**
 * 智能体商店：管理员在后台上传、写更新说明、发布；客户端只做安装和更新。
 * 包从服务端下载，装到本机后和本地导入的智能体没有区别。
 */

export function listStoreAgents(): Promise<StoreItem[]> {
  return sdkCall((client) => client.store.listAgents())
}

export function listStoreVersions(slug: string): Promise<StoreVersion[]> {
  return sdkCall((client) => client.store.listVersions(slug))
}

/** 下载某个版本的 .cpk，SDK 直接返回 base64，交给主进程校验并安装。 */
export function downloadStorePackage(slug: string, version: string): Promise<string> {
  return sdkCall((client) => client.store.download(slug, version))
}

/** 比较两个版本号：>0 表示 a 更新。 */
export function compareStoreVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0)
    if (diff) return diff
  }
  return 0
}
