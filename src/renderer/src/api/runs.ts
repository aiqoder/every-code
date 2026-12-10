import { sdkCall, sdkClient } from '@/lib/sdk'
import type { ChatBody, ChatEvent, RunBoard, RunFrame } from 'chengzi-agent-sdk/browser'
import { waitForRunEnd } from './runStream'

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
  try {
    await waitForRunEnd(runId, (opts) => subscribeRunEvents(conversationId, opts), signal, onEvent)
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
