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

/**
 * 提交 AskQuestion 的选择。text 只在选了「其他」时带上。
 *
 * 提问 id（服务端发问时给的那个）和题目 id 是两件事：路径用提问 id，
 * body 里每题带自己的 id，所以两个都要传——SDK 0.1.10 起是显式签名。
 */
export function answerQuestion(
  conversationId: number,
  questionId: string,
  answers: QuestionAnswerInput[]
): Promise<unknown> {
  const body = answers.map((answer) => ({
    questionId: answer.questionId || questionId,
    selected: answer.selected,
    ...(answer.text ? { text: answer.text } : {})
  }))
  return sdkCall((client) => client.runs.answerQuestion(conversationId, questionId, body), {
    method: 'write'
  })
}
