import request from '@/utils/request'

export interface Conversation {
  id: number
  title: string
  modelId: number
  modelName: string
  clientId: string
  workspace: string
  workspaceId?: number
  createdAt?: string
  updatedAt?: string
}

export interface ChatMessage {
  id: number
  role: string
  content: string
  toolCallId: string
  toolName: string
  metadata: string
}

export interface ConversationDetail extends Conversation {
  messages: ChatMessage[]
}

interface Page<T> {
  list?: T[]
  total?: number
}

export async function listConversations(
  clientId: string,
  workspaceId?: number
): Promise<Conversation[]> {
  const result: Conversation[] = []
  const pageSize = 100
  for (let page = 1; ; page += 1) {
    const data = (await request.get('/conversations', {
      params: { page, pageSize, clientId, workspaceId }
    })) as unknown as Page<Conversation>
    const items = data.list || []
    result.push(...items)
    if (
      !items.length ||
      items.length < pageSize ||
      (data.total !== undefined && result.length >= data.total)
    ) {
      return result
    }
  }
}

export function getConversation(id: number): Promise<ConversationDetail> {
  return request.get(`/conversations/${id}`).then((data) => {
    const detail = data as unknown as ConversationDetail
    detail.messages = detail.messages || []
    return detail
  })
}

export function createConversation(input: {
  modelId: number
  clientId: string
  title: string
  workspace: string
  workspaceId?: number
}): Promise<Conversation> {
  return request.post('/conversations', input) as unknown as Promise<Conversation>
}

export function deleteConversation(id: number): Promise<void> {
  return request.delete(`/conversations/${id}`) as unknown as Promise<void>
}

export function renameConversation(id: number, title: string): Promise<Conversation> {
  return request.put(`/conversations/${id}/title`, { title }) as unknown as Promise<Conversation>
}

export function revertConversation(id: number, messageId: number): Promise<ConversationDetail> {
  return request.post(`/conversations/${id}/revert`, { messageId }).then((data) => {
    const detail = data as unknown as ConversationDetail
    detail.messages = detail.messages || []
    return detail
  })
}
