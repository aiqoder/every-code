import { AbortError, ChengziApiError } from 'chengzi-agent-sdk/browser'

/**
 * SDK 调用的重试口径。
 *
 * 从旧 axios 拦截器迁过来时保持同一套行为：
 * - 业务错误（envelope code >= 0）直接失败；
 * - 网络错误 / 429 读写都重试；
 * - 超时与 5xx 只对幂等（GET）请求重试；
 * - 主动取消不重试。
 */

export type ErrorKind =
  'business' | 'client' | 'ratelimit' | 'server' | 'timeout' | 'network' | 'unknown'

export interface RetryPolicy {
  /** GET 默认幂等，写操作默认不重试超时与 5xx。 */
  method?: 'get' | 'write'
  /** false 关闭自动重试（例如发起一轮对话）。 */
  retry?: boolean
}

export function classifySdkError(err: unknown): ErrorKind {
  if (err instanceof AbortError) return 'client'
  if (err instanceof Error && err.name === 'AbortError') return 'client'
  if (err instanceof ChengziApiError) {
    if (err.code >= 0 && err.status !== 0) return 'business'
    if (err.status === 0) {
      return /超时|timeout/i.test(err.message) ? 'timeout' : 'network'
    }
    if (err.status === 429) return 'ratelimit'
    if (err.status >= 500) return 'server'
    return 'client'
  }
  if (err && typeof err === 'object') {
    const name = (err as { name?: string }).name
    if (name === 'AbortError') return 'client'
  }
  return 'unknown'
}

export function retryable(kind: ErrorKind, idempotent: boolean): boolean {
  switch (kind) {
    case 'business':
    case 'client':
    case 'unknown':
      return false
    case 'ratelimit':
    case 'network':
      return true
    case 'timeout':
    case 'server':
      return idempotent
  }
}

/** 默认次数：GET 2 次，写操作 1 次；显式 retry: false 关闭。 */
export function retryLimit(options: RetryPolicy = {}): number {
  if (options.retry === false) return 0
  return (options.method ?? 'get') === 'get' ? 2 : 1
}

/** 退避延迟：600ms 起指数增长，抖动 ±20%，不低于 80ms。 */
export function retryDelayMs(attempt: number): number {
  const exponential = 600 * 2 ** Math.max(0, attempt - 1)
  const jitter = exponential * 0.2 * (Math.random() * 2 - 1)
  return Math.max(80, Math.round(exponential + jitter))
}
