import { ChengziAgentClientCore } from 'chengzi-agent-sdk/browser'
import { readApiBase, readApiKey } from './sessionConfig'
import { triggerNetworkError } from './networkGuard'
import { classifySdkError, retryable, retryDelayMs, retryLimit, type RetryPolicy } from './retry'

/**
 * 渲染进程的 SDK 客户端。所有对 chengzi-agent-server 的 REST/SSE 调用都从这里走，
 * 不再手写 axios / fetch：
 * - 客户端按「接口地址 + 密钥」缓存，登录态变化后自动重建；
 * - sdkCall 复刻原来拦截器的重试、业务错误与断网弹窗口径。
 */

export type SdkCallOptions = RetryPolicy

let client: ChengziAgentClientCore | null = null
let signature = ''

/** 当前登录态对应的 SDK 客户端；接口地址或密钥变化时重建。 */
export function sdkClient(): ChengziAgentClientCore {
  const baseUrl = readApiBase()
  const apiKey = readApiKey()
  const next = `${baseUrl}\n${apiKey}`
  if (!client || signature !== next) {
    client = new ChengziAgentClientCore({
      baseUrl,
      auth: { apiKey },
      timeoutMs: 15_000
    })
    signature = next
  }
  return client
}

/** 登出或切换账号后调用，丢掉旧客户端。 */
export function resetSdkClient(): void {
  client = null
  signature = ''
}

/**
 * 执行一次 SDK 调用，并沿用原 axios 拦截器的恢复策略：
 * - 业务错误（envelope code != 0）直接抛，不重试、不弹断网；
 * - 网络错误 / 429 重发（GET 2 次、写 1 次），超时与 5xx 只对幂等请求重试；
 * - 最终仍失败且请求没到服务器时，触发全局断网弹窗。
 */
export async function sdkCall<T>(
  run: (client: ChengziAgentClientCore) => Promise<T>,
  options: SdkCallOptions = {}
): Promise<T> {
  const idempotent = (options.method ?? 'get') === 'get'
  const limit = retryLimit(options)
  let attempt = 0
  while (true) {
    try {
      return await run(sdkClient())
    } catch (err) {
      const kind = classifySdkError(err)
      if (attempt < limit && retryable(kind, idempotent)) {
        attempt += 1
        await sleep(retryDelayMs(attempt))
        continue
      }
      if (kind === 'network' || kind === 'timeout') {
        triggerNetworkError(errorMessage(err))
      }
      throw normalizeError(err)
    }
  }
}

function normalizeError(err: unknown): Error {
  if (err instanceof Error) return err
  return new Error(errorMessage(err))
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || String(err)
  return String(err ?? '网络错误')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
