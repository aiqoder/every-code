import request from '@/utils/request'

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
  return request.post('/feedbacks', {
    source: 'chat_error',
    content: input.content,
    prompt: input.prompt || '',
    conversationId: input.conversationId || 0,
    runId: input.runId || '',
    agentId: input.agentId || '',
    modelName: input.modelName || '',
    workspace: input.workspace || '',
    page: input.page || 'chat'
  })
}
