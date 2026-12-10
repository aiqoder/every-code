import type { LibrarySkillView, LibraryToolView, McpServerView } from 'chengzi-agent-sdk'
import { ensureClientId } from '@/lib/clientId'
import { sdkCall } from '@/lib/sdk'
import { readApiBase, readApiKey } from '@/lib/sessionConfig'

/**
 * 服务端能力库。页面展示服务端数据；本机目录只作为同步源。
 * 本机 clientId 归属的条目可编辑/删除；共享/全局条目只读。
 */

export function listServerTools(): Promise<LibraryToolView[]> {
  return sdkCall((client) => client.tools.list())
}

export function listServerSkills(): Promise<LibrarySkillView[]> {
  return sdkCall((client) => client.skills.list())
}

/** MCP Server 只有按客户端归属的条目，没有共享项。 */
export function listServerMcpServers(): Promise<McpServerView[]> {
  const clientId = ensureClientId()
  return sdkCall((client) => client.mcpServers.list(clientId || undefined))
}

export function ownedByMe(item: { clientId?: string }): boolean {
  return (item.clientId ?? '') === ensureClientId()
}

/**
 * 内置工具（由客户端实现的编码工具，如 read / write / shell_exec）的账号级开关。
 *
 * 服务端 SDK 还没有封装这两个接口，直接走 REST：
 * 定义权在服务端，客户端只做开关，关掉后模型在下一轮对话就看不到它。
 */
export interface BuiltinToolSetting {
  name: string
  displayName: string
  description: string
  disabled: boolean
}

async function rawRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const base = readApiBase().replace(/\/$/, '')
  const key = readApiKey()
  const headers: Record<string, string> = {}
  if (key) headers.Authorization = `Bearer ${key}`
  if (init?.body) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(`${base}${path}`, { ...init, headers })
  } catch (err) {
    throw new Error(err instanceof Error ? `请求失败：${err.message}` : '请求失败', { cause: err })
  }
  const payload = (await res.json().catch(() => null)) as {
    code?: number
    msg?: string
    data?: T
  } | null
  if (!res.ok || !payload || payload.code !== 0) {
    throw new Error(payload?.msg || '请求失败')
  }
  return payload.data as T
}

/** 全部内置工具及当前账号的启用状态。无记录 = 启用。 */
export function listBuiltinToolSettings(): Promise<BuiltinToolSetting[]> {
  return rawRequest<{ list: BuiltinToolSetting[] }>('/tools/builtin/settings').then(
    (data) => data?.list ?? []
  )
}

/** 切换一个内置工具的启用状态；disabled=true 表示停用。 */
export function saveBuiltinToolSetting(name: string, disabled: boolean): Promise<unknown> {
  return rawRequest('/tools/builtin/settings', {
    method: 'PUT',
    body: JSON.stringify({ name, disabled })
  })
}
