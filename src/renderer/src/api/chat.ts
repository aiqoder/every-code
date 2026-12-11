import { sdkCall } from '@/lib/sdk'

export type {
  ChatEvent,
  ChatToolResult,
  ChatAttachmentInput,
  ChatBody
} from 'chengzi-agent-sdk/browser'

/**
 * 运行中插话：把消息注入正在跑的这一轮，服务端在步边界生效，不打断已产出的内容。
 * 本轮已结束/正在停止时抛错，调用方回落成排队。
 */
export function steerRun(conversationId: number, content: string): Promise<unknown> {
  return sdkCall((client) => client.runs.steer(conversationId, { content }), {
    method: 'write'
  })
}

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
