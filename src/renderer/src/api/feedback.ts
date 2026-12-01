import { sdkCall } from '@/lib/sdk'

/** 对话错误的自动上报。服务端按 source=chat_error 归类，后台在「反馈处理」里跟进。 */
export interface ChatErrorFeedbackInput {
  /** 错误原文，必填 */
  content: string
  /** 触发这次发送的用户原文（可选，方便复现） */
  prompt?: string
  conversationId?: number
  runId?: string
  agentId?: string
  modelName?: string
  workspace?: string
  page?: string
}

export function submitChatErrorFeedback(input: ChatErrorFeedbackInput): Promise<unknown> {
  return sdkCall((client) => client.feedback.submitChatError(input), { method: 'write' })
}
