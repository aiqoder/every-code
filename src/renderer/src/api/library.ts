import type { LibrarySkillView, LibraryToolView, McpServerView } from 'chengzi-agent-sdk'
import { ensureClientId } from '@/lib/clientId'
import { sdkCall } from '@/lib/sdk'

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
