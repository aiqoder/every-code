import { sdkCall, sdkClient } from '@/lib/sdk'
import type { ChatBody, ChatEvent, RunBoard, RunFrame } from 'chengzi-agent-sdk/browser'

export type { RunFrame }

/**
 * 发起一轮挂在会话上的运行，立即返回 runId。
 * 事件不跟这个请求走，统一由 subscribeRunEvents 订阅接收。
 *
 * 重试放在服务端：一轮没有任何产出就中断时，服务端会自己整轮重跑并推
 * run_retrying，客户端不需要也不应该重发这个写请求——同一会话只允许一轮
 * 运行，客户端重发只会撞上「会话正在生成」。
 */
export function startRun(
  conversationId: number,
  body: ChatBody
): Promise<{ runId: string; conversationId: number }> {
  return sdkCall((client) => client.runs.start(conversationId, body), {
    method: 'write',
    retry: false
  })
}

/** 停止会话当前运行；所有订阅端（包括手机）都会收到 run_stopped。 */
export function stopRun(conversationId: number): Promise<{ ok: boolean }> {
  // 重复停止只会回「当前没有正在进行的运行」，不影响结果，但没必要在客户端重发。
  return sdkCall((client) => client.runs.stop(conversationId), {
    method: 'write',
    retry: false
  })
}

export interface RunSubscribeOptions {
  /** 断线续传游标，形如 `${runId}:${seq}`；服务端只补这之后的事件 */
  after?: string
  signal: AbortSignal
  onFrame: (frame: RunFrame) => void
}

/**
 * GET /conversations/:id/runs/events 常驻订阅会话运行。
 * 多端同时订阅同一会话即可实时看到同一轮运行；没有运行时服务端推 idle 并保持连接。
 * 连接结束（断开/服务器关闭）时 Promise 结算，由调用方带游标重连。
 */
export function subscribeRunEvents(
  conversationId: number,
  opts: RunSubscribeOptions
): Promise<void> {
  return sdkClient().runs.subscribe(conversationId, {
    after: opts.after,
    signal: opts.signal,
    onEvent: opts.onFrame
  })
}

/**
 * 跑完一轮运行才结算：POST /runs 发起，订阅事件直到本轮结束（idle 表示已落库）。
 * 供定时任务等无页面场景使用；signal 中止会请求服务端停止运行。
 */
export async function runChatOnce(
  conversationId: number,
  body: ChatBody,
  onEvent: (event: ChatEvent) => void,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) throw new DOMException('已停止', 'AbortError')
  const { runId } = await startRun(conversationId, body)
  const stopOnAbort = (): void => {
    void stopRun(conversationId).catch(() => undefined)
  }
  signal.addEventListener('abort', stopOnAbort, { once: true })
  let cursorRun = ''
  let cursorSeq = 0
  let sawRun = false
  let finished = false
  let stopped = false
  let done = false
  try {
    let delay = 1000
    while (!done) {
      if (signal.aborted) throw new DOMException('已停止', 'AbortError')
      const attempt = new AbortController()
      const abortAttempt = (): void => attempt.abort()
      signal.addEventListener('abort', abortAttempt, { once: true })
      try {
        await subscribeRunEvents(conversationId, {
          after: cursorRun ? `${cursorRun}:${cursorSeq}` : undefined,
          signal: attempt.signal,
          onFrame: (frame) => {
            if (frame.type === 'idle') {
              // 本轮结束后服务端才推 idle，此时消息已落库，可以安全结算。
              if (sawRun && finished) done = true
              return
            }
            const rid = frame.runId || ''
            if (!rid) return
            if (rid === cursorRun && (frame.seq ?? 0) <= cursorSeq) return
            cursorRun = rid
            cursorSeq = frame.seq ?? 0
            if (rid !== runId) return
            sawRun = true
            if (frame.type === 'run_stopped') {
              stopped = true
              finished = true
              return
            }
            if (frame.type === 'run_finished') finished = true
            onEvent(frame)
          }
        })
        delay = 1000
      } catch {
        // 连接失败/中断：退避后带游标重连
      }
      signal.removeEventListener('abort', abortAttempt)
      if (!done && !signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, delay))
        delay = Math.min(delay * 2, 15000)
      }
    }
    if (stopped || signal.aborted) throw new DOMException('已停止', 'AbortError')
  } finally {
    signal.removeEventListener('abort', stopOnAbort)
  }
}

/** 看板类型由 SDK 提供，客户端只做转发，避免两边字段漂移。 */
export type { RunBoard, RunBoardItem, RunBoardStatus } from 'chengzi-agent-sdk/browser'

/**
 * GET /api/runs/board：当前用户仍在跑、以及刚跑完（服务端保留期内）的运行。
 * 这是「这个会话到底跑完没有」的权威答案：切走会话、重开应用、别的端发起都一样。
 */
export function fetchRunBoard(): Promise<RunBoard> {
  return sdkCall((client) => client.runs.board())
}
