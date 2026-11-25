import type { StoreItem, StoreVersion } from '@shared/capability'
import { readApiBase, readApiKey } from '@/lib/sessionConfig'
import request from '@/utils/request'

/**
 * 智能体商店：管理员在后台上传、写更新说明、发布；客户端只做安装和更新。
 * 包从服务端下载，装到本机后和本地导入的智能体没有区别。
 */

export async function listStoreAgents(): Promise<StoreItem[]> {
  const data = (await request.get('/store/agents')) as { list?: StoreItem[] } | null
  return Array.isArray(data?.list) ? data.list : []
}

export async function listStoreVersions(slug: string): Promise<StoreVersion[]> {
  const data = (await request.get(`/store/agents/${encodeURIComponent(slug)}/versions`)) as {
    list?: StoreVersion[]
  } | null
  return Array.isArray(data?.list) ? data.list : []
}

/** 下载某个版本的 .cpk，转成 base64 交给主进程校验并安装。 */
export async function downloadStorePackage(slug: string, version: string): Promise<string> {
  const base = readApiBase()
  if (!base) throw new Error('还没有配置服务器地址')
  const url = new URL(`${base}/store/agents/${encodeURIComponent(slug)}/${encodeURIComponent(version)}/download`)
  const apiKey = readApiKey()
  if (apiKey) url.searchParams.set('api_key', apiKey)
  const res = await fetch(url)
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(text || `下载失败: HTTP ${res.status}`)
  }
  const buffer = new Uint8Array(await res.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < buffer.length; i += chunk) {
    binary += String.fromCharCode(...buffer.subarray(i, i + chunk))
  }
  return btoa(binary)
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
