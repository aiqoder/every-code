import request from '@/utils/request'

export interface ChatEvent {
  type: string
  /** 共享运行 ID（runs 事件流携带） */
  runId?: string
  /** 本轮内单调递增的事件序号（runs 事件流携带） */
  seq?: number
  text?: string
  toolCallId?: string
  toolName?: string
  arguments?: string
  result?: string
  error?: string
  goal?: string
  data?: Record<string, unknown>
}

export interface ChatToolResult {
  toolCallId: string
  name?: string
  result: string
}

export interface ChatBody {
  content?: string
  agentId: string
  clientId: string
  /** 本轮使用的模型；省略时服务端沿用会话上记录的模型。 */
  modelId?: number
  toolResults?: ChatToolResult[]
}

export interface QuestionAnswerInput {
  questionId: string
  selected: string[]
  text?: string
}

/** 提交 AskQuestion 的选择。text 只在选了「其他」时带上。 */
export function answerQuestion(
  conversationId: number,
  questionId: string,
  answers: QuestionAnswerInput[]
): Promise<unknown> {
  return request.post(
    `/conversations/${conversationId}/questions/${encodeURIComponent(questionId)}`,
    { answers }
  )
}
