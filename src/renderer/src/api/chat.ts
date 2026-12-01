import { sdkCall } from '@/lib/sdk'

export type {
  ChatEvent,
  ChatToolResult,
  ChatAttachmentInput,
  ChatBody
} from 'chengzi-agent-sdk/browser'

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
  // SDK 从首项推断问题 ID；调用方没填齐时用入参补齐。
  const list = answers.map((answer) => (answer.questionId ? answer : { ...answer, questionId }))
  return sdkCall((client) => client.runs.answerQuestion(conversationId, list), {
    method: 'write'
  })
}
