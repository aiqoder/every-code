import type { AxiosRequestConfig } from 'axios'

/**
 * 请求重试策略：只对「瞬时、可恢复」的故障自动重发，业务报错与客户端错误不碰。
 *
 * 分类口径：
 * - network：连接根本没建立（连接拒绝 / DNS 失败 / 断流），重发基本没有重复副作用；
 * - timeout：请求超时，无法确认服务端是否已收到；
 * - ratelimit：429 限流，语义上稍后重试是安全的；
 * - server：5xx 服务端错误；
 * - business：服务端业务失败（code != 0，含参数错误、鉴权失败、模型报错）；
 * - client：其余 4xx。
 *
 * 写操作（POST/PUT/PATCH/DELETE）只有 network 与 ratelimit 自动重试一次；
 * timeout / server 不重试，避免服务端已落库又被重复发起一轮。
 *
 * 例外：发起一轮对话（POST /conversations/:id/runs）不走这里的重试，
 * 显式 retry:false。一轮失败的重跑由服务端负责（零产出时整轮重跑并推
 * run_retrying 事件），客户端重发同一个写请求只会撞上「会话正在生成」。
 */

/** 可自动重试的瞬时故障类别。 */
export type RetryableKind = 'network' | 'timeout' | 'ratelimit' | 'server'
export type ErrorKind = RetryableKind | 'business' | 'client' | 'unknown'

export interface RetryOptions {
  /** 重试次数（不含首次）；默认幂等请求 2 次，写操作 1 次。 */
  retries?: number
  /** 首次重试前的基础延迟（毫秒），之后按指数退避。 */
  baseDelay?: number
}

declare module 'axios' {
  interface AxiosRequestConfig {
    /** false 关闭重试；数字为重试次数；对象可细调次数与基础延迟。 */
    retry?: boolean | number | RetryOptions
    /** 拦截器内部记账：已重试次数。 */
    __retryCount?: number
  }
}

const IDEMPOTENT_METHODS = new Set(['get', 'head', 'options', 'trace'])

/** 服务端业务失败标记：success 拦截器 reject 时挂上，错误拦截器据此跳过重试与断网弹窗。 */
export function markBusinessError(err: Error): Error & { business: boolean } {
  return Object.assign(err, { business: true })
}

/** 把任意请求错误归到一个类别，重试判定只认这个分类，不直接读 HTTP 细节。 */
export function classifyRequestError(error: unknown): ErrorKind {
  if (error instanceof Error && (error as { business?: boolean }).business) return 'business'
  const response = (error as { response?: { status?: number } })?.response
  if (response) {
    const status = response.status ?? 0
    if (status === 429) return 'ratelimit'
    if (status >= 500) return 'server'
    return 'client'
  }
  const code = (error as { code?: string })?.code
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : ''
  // 用户主动取消（abort / 组件卸载）：绝不能当瞬时故障再发一次。
  if (code === 'ERR_CANCELED' || name === 'CanceledError' || name === 'AbortError') return 'client'
  if (code === 'ECONNABORTED' || /timeout|timed? out|超时/i.test(message)) return 'timeout'
  if (code || message) return 'network'
  return 'unknown'
}

/** 方法是否天然幂等；只有幂等请求才允许对超时 / 5xx 重试。 */
export function isIdempotentRequest(config?: AxiosRequestConfig): boolean {
  const method = (config?.method || 'get').toLowerCase()
  return IDEMPOTENT_METHODS.has(method)
}

/** 当前错误是否值得再发一次。 */
export function shouldRetry(error: unknown, config?: AxiosRequestConfig): boolean {
  switch (classifyRequestError(error)) {
    case 'business':
    case 'client':
    case 'unknown':
      return false
    case 'ratelimit':
    case 'network':
      return true
    case 'timeout':
    case 'server':
      return isIdempotentRequest(config)
  }
}

/** 该请求允许的重试次数；显式配置优先，否则按方法给默认值。 */
export function retryLimit(config?: AxiosRequestConfig): number {
  const raw = config?.retry
  if (raw === false) return 0
  if (typeof raw === 'number') return Math.max(0, Math.floor(raw))
  if (typeof raw === 'object' && typeof raw.retries === 'number') {
    return Math.max(0, Math.floor(raw.retries))
  }
  return isIdempotentRequest(config) ? 2 : 1
}

/** 重试基础延迟（毫秒）。 */
export function retryBaseDelay(config?: AxiosRequestConfig): number {
  const raw = config?.retry
  if (typeof raw === 'object' && typeof raw.baseDelay === 'number') {
    return Math.max(0, raw.baseDelay)
  }
  return 600
}

/**
 * 指数退避延迟：attempt 从 1 开始，base、2*base、4*base……
 * 叠加 ±20% 抖动，避免一批同时失败的请求在同一时刻重试形成惊群。
 */
export function retryDelay(attempt: number, base = 600, jitterRatio = 0.2): number {
  const exponential = base * 2 ** Math.max(0, attempt - 1)
  const jitter = exponential * jitterRatio * (Math.random() * 2 - 1)
  return Math.max(80, Math.round(exponential + jitter))
}
