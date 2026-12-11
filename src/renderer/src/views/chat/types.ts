export type QuestionStatus = 'pending' | 'submitting' | 'done' | 'timeout'

export interface QuestionOption {
  id: string
  label: string
}

export interface TimelineQuestionItem {
  id: string
  prompt: string
  allowMultiple: boolean
  options: QuestionOption[]
}

export interface TimelineQuestion {
  questionId: string
  title: string
  questions: TimelineQuestionItem[]
  status: QuestionStatus
  timeoutSec?: number
  deadlineAt?: number
  error?: string
}

export interface QuestionAnswer {
  questionId: string
  selected: string[]
  text?: string
}

export interface QuestionAnswerPayload {
  toolCallId: string
  questionId: string
  answers: QuestionAnswer[]
}

/** 用户消息带的附件。preview 是本机刚发时用的 data URL，历史消息按 file 让服务端出图。 */
export interface TimelineAttachment {
  fileName: string
  mimeType: string
  kind: string
  file?: string
  preview?: string
}

export type TimelineItem =
  | {
      kind: 'user'
      id: string
      text: string
      attachments?: TimelineAttachment[]
      /** 本轮运行中插话注入的用户消息 */
      steer?: boolean
      /**
       * 插话还没进历史：本机浮层气泡。
       * 服务端在步边界注入、本轮落库后历史里才会出现这条消息，届时浮层自动撤掉。
       */
      steerPending?: boolean
      /** 浮层气泡：服务端已经确认注入本轮（run_steer 事件到了） */
      steerInjected?: boolean
    }
  | { kind: 'assistant'; id: string; text: string; reasoning: string }
  | {
      kind: 'tool'
      id: string
      name: string
      args: string
      result: string
      pending: boolean
      question?: TimelineQuestion
    }
  | { kind: 'note'; id: string; text: string; tone: 'error' | 'info' }

export type ToolTimelineItem = Extract<TimelineItem, { kind: 'tool' }>

let localSeq = 0

export function nextId(prefix: string): string {
  localSeq += 1
  return `${prefix}-${localSeq}`
}
