import type { ChatEvent, RunFrame } from 'chengzi-agent-sdk/browser'

/** 一次订阅（GET /conversations/:id/runs/events）对应的参数。 */
export interface RunStreamOptions {
  /** 断线续传游标，形如 `${runId}:${seq}`。 */
  after?: string
  signal: AbortSignal
  onFrame: (frame: RunFrame) => void
}

/**
 * 订阅实现。服务端的连接是常驻的：本轮结束后只推 idle，不会主动断开，
 * 所以调用方必须自己结束订阅（见下面的 attempt.abort）。
 */
export type SubscribeRunStream = (opts: RunStreamOptions) => Promise<void>

/**
 * 跟踪一轮运行，直到服务端确认消息已落库。
 *
 * 收尾条件：收到本轮的 run_finished（或 run_stopped）后，再收到 idle。
 * idle 之后服务端保持连接、不会自己关闭，因此这里必须主动 abort 当前订阅，
 * 否则 `await subscribe(...)` 永远不返回，调用方（定时任务）的结算逻辑也永远跑不到。
 */
export async function waitForRunEnd(
  runId: string,
  subscribe: SubscribeRunStream,
  signal: AbortSignal,
  onEvent: (event: ChatEvent) => void
): Promise<void> {
  let cursorRun = ''
  let cursorSeq = 0
  let sawRun = false
  let finished = false
  let stopped = false
  let done = false
  let delay = 1000

  while (!done) {
    if (signal.aborted) throw new DOMException('已停止', 'AbortError')
    const attempt = new AbortController()
    const abortAttempt = (): void => attempt.abort()
    signal.addEventListener('abort', abortAttempt, { once: true })
    try {
      await subscribe({
        after: cursorRun ? `${cursorRun}:${cursorSeq}` : undefined,
        signal: attempt.signal,
        onFrame: (frame) => {
          if (frame.type === 'idle') {
            // 本轮结束后服务端才推 idle，此时消息已落库，可以安全结算。
            if (sawRun && finished) {
              done = true
              // 服务端不会为 idle 断开连接：主动断开，让 await 正常返回。
              attempt.abort()
            }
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
      // 订阅正常返回说明连接被服务端断开，下一轮从头退避重连。
      delay = 1000
    } catch {
      // 连接失败/中断：退避后带游标重连。
    }
    signal.removeEventListener('abort', abortAttempt)
    if (!done && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, 15000)
    }
  }

  if (stopped || signal.aborted) throw new DOMException('已停止', 'AbortError')
}
