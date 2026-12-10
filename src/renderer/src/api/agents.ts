import type { AgentView, SaveAgentInput } from 'chengzi-agent-sdk'
import { ensureClientId } from '@/lib/clientId'
import { sdkCall } from '@/lib/sdk'
import { readApiBase, readApiKey } from '@/lib/sessionConfig'

/** 智能体全部存在服务端；本地不保留任何定义。 */

/** 全部可见智能体：本机 clientId 的 + 控制台共享的（clientId 为空）。 */
export function listVisibleAgents(): Promise<AgentView[]> {
  const clientId = ensureClientId()
  return sdkCall((client) => client.agents.list(clientId || undefined))
}

/** 本机可运行/可编辑的智能体。共享智能体的技能目录可能属于别的客户端，不进聊天选择。 */
export async function listMyAgents(): Promise<AgentView[]> {
  const clientId = ensureClientId()
  const list = await listVisibleAgents()
  return list.filter((agent) => (agent.clientId ?? '') === clientId)
}

export function getAgent(id: number): Promise<AgentView> {
  return sdkCall((client) => client.agents.get(id))
}

export function createAgent(input: SaveAgentInput): Promise<AgentView> {
  return sdkCall((client) => client.agents.create(input), { method: 'write' })
}

/** 保存体在 SDK 基础上增加「取消管理员共享条目」列表。 */
export type UpdateAgentInput = SaveAgentInput & {
  disabledToolIds?: number[]
  disabledSkillIds?: number[]
  /** 绑定的 MCP 连接器；整台挂载它的工具目录。 */
  mcpServerIds?: number[]
}

export function updateAgent(id: number, input: UpdateAgentInput): Promise<AgentView> {
  return sdkCall((client) => client.agents.update(id, input), { method: 'write' })
}

export function removeAgent(id: number): Promise<unknown> {
  return sdkCall((client) => client.agents.remove(id), { method: 'write' })
}

/**
 * 上传一张本地图片当智能体头像。
 * 图存服务端，avatar 字段被服务端改写成 /api/agents/<id>/avatar?v=...，
 * 这样换一台电脑打开同一个智能体也能看到图标。
 */
export async function uploadAgentAvatar(id: number, file: Blob): Promise<AgentView> {
  const base = readApiBase().replace(/\/$/, '')
  const key = readApiKey()
  const form = new FormData()
  form.append('file', file, file instanceof File && file.name ? file.name : 'avatar.png')
  let res: Response
  try {
    res = await fetch(`${base}/agents/${id}/avatar`, {
      method: 'POST',
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
      body: form
    })
  } catch (err) {
    throw new Error(err instanceof Error ? `上传头像失败：${err.message}` : '上传头像失败')
  }
  const payload = (await res.json().catch(() => null)) as
    | { code?: number; msg?: string; data?: AgentView }
    | null
  if (!res.ok || !payload || payload.code !== 0 || !payload.data) {
    throw new Error(payload?.msg || '上传头像失败')
  }
  return payload.data
}

/** 新建智能体的业务标识：名称转 slug + 短随机后缀，避免与已有标识冲突。 */
export function makeAgentId(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 40)
  const suffix = Math.random().toString(36).slice(2, 8)
  return `${base || 'agent'}-${suffix}`
}
