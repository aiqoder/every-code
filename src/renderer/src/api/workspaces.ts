import request from '@/utils/request'

export interface Workspace {
  id: number
  /** 归属客户端标识；空间按用户 + 客户端隔离。 */
  clientId: string
  name: string
  description: string
  icon: string
  /** 是否已归档。归档后不再出现在空间列表里，但记录和归属都保留。 */
  archived?: boolean
  /** 归档时间，未归档时为空串。 */
  archivedAt?: string
  createdAt?: string
  updatedAt?: string
}

export interface WorkspaceInput {
  name: string
  description: string
  icon: string
}

/** 列表范围。缺省 active 是客户端语义，只返回未归档的空间。 */
export type WorkspaceStatus = 'active' | 'archived' | 'all'

export async function listWorkspaces(
  clientId: string,
  status: WorkspaceStatus = 'active'
): Promise<Workspace[]> {
  const data = (await request.get('/workspaces', {
    params: { clientId, ...(status === 'active' ? {} : { status }) }
  })) as unknown as { list?: Workspace[] }
  return data.list || []
}

export function createWorkspace(input: WorkspaceInput, clientId: string): Promise<Workspace> {
  return request.post('/workspaces', { ...input, clientId }) as unknown as Promise<Workspace>
}

export function updateWorkspace(
  id: number,
  input: WorkspaceInput,
  clientId: string
): Promise<Workspace> {
  return request.put(`/workspaces/${id}`, {
    ...input,
    clientId
  }) as unknown as Promise<Workspace>
}

/** 归档空间。工作空间没有删除语义，归档只是让它从列表里隐去，可随时恢复。 */
export function archiveWorkspace(id: number, clientId: string): Promise<Workspace> {
  return request.post(`/workspaces/${id}/archive`, { clientId }) as unknown as Promise<Workspace>
}

/** 恢复已归档的空间。 */
export function unarchiveWorkspace(id: number, clientId: string): Promise<Workspace> {
  return request.post(`/workspaces/${id}/unarchive`, { clientId }) as unknown as Promise<Workspace>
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

/** 空间与本机目录的绑定。同一客户端下一个目录只属于一个空间。 */
export interface WorkspaceDirectoryBinding {
  workspaceId: number
  path: string
  updatedAt?: string
}

/** 拉取该客户端全部空间的目录绑定（含归档空间的绑定）。 */
export async function listWorkspaceDirectories(
  clientId: string
): Promise<WorkspaceDirectoryBinding[]> {
  const data = (await request.get('/workspaces/directories', {
    params: { clientId }
  })) as unknown as { list?: WorkspaceDirectoryBinding[] }
  return data.list || []
}

/**
 * 用 paths 整体覆盖指定空间的目录列表（空数组表示清空）。
 * 目录已挂在别的空间时服务端会改挂到当前空间；幂等。
 */
export async function setWorkspaceDirectories(
  workspaceId: number,
  clientId: string,
  paths: string[]
): Promise<WorkspaceDirectoryBinding[]> {
  const data = (await request.put(`/workspaces/${workspaceId}/directories`, {
    clientId,
    paths
  })) as unknown as { list?: WorkspaceDirectoryBinding[] }
  return data.list || []
}
