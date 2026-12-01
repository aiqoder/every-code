import { sdkCall } from '@/lib/sdk'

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

export function listConversations(
  clientId: string,
  workspaceId?: number
): Promise<Conversation[]> {
  return sdkCall((client) => client.conversations.listAll({ clientId, workspaceId }))
}

export function getConversation(id: number): Promise<ConversationDetail> {
  return sdkCall((client) => client.conversations.get(id)).then((detail) => {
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
  return sdkCall((client) => client.conversations.create(input), { method: 'write' })
}

export function deleteConversation(id: number): Promise<void> {
  return sdkCall((client) => client.conversations.remove(id), { method: 'write' }).then(
    () => undefined
  )
}

export function renameConversation(id: number, title: string): Promise<Conversation> {
  return sdkCall((client) => client.conversations.updateTitle(id, title), {
    method: 'write'
  }) as Promise<Conversation>
}

export function revertConversation(id: number, messageId: number): Promise<ConversationDetail> {
  return sdkCall((client) => client.conversations.revert(id, messageId), { method: 'write' })
}
