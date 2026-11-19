import request from '@/utils/request'

export interface Workspace {
  id: number
  name: string
  description: string
  icon: string
  createdAt?: string
  updatedAt?: string
}

export interface WorkspaceInput {
  name: string
  description: string
  icon: string
}

export const workspaceIcons = [
  '📁',
  '💻',
  '🚀',
  '💡',
  '🎨',
  '📚',
  '🔬',
  '🌱',
  '🎯',
  '🏠',
  '🛠️',
  '✨'
]

export async function listWorkspaces(): Promise<Workspace[]> {
  const data = (await request.get('/workspaces')) as unknown as { list?: Workspace[] }
  return data.list || []
}

export function createWorkspace(input: WorkspaceInput): Promise<Workspace> {
  return request.post('/workspaces', input) as unknown as Promise<Workspace>
}

export function updateWorkspace(id: number, input: WorkspaceInput): Promise<Workspace> {
  return request.put(`/workspaces/${id}`, input) as unknown as Promise<Workspace>
}

/**
 * 把旧版本按目录保存的会话和任务归入指定空间。
 * 只处理仍未归属（workspace_id=0）的记录，已有归属不会被覆盖。
 */
export async function importWorkspaceDirectories(
  workspaceId: number,
  clientId: string,
  paths: string[]
): Promise<{ unassigned: number }> {
  const data = (await request.post(`/workspaces/${workspaceId}/import`, {
    clientId,
    paths
  })) as unknown as { unassigned?: number }
  return { unassigned: data.unassigned || 0 }
}

export function routeWorkspaceId(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return undefined
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : undefined
}
