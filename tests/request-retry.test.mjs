/**
 * 请求重试策略 —— 回归测试。
 *
 * 运行：node tests/request-retry.test.mjs
 *
 * 盯住四条口径：
 * - 业务错误 / 4xx 绝不重试；
 * - 写操作只在「连接没建立」和「限流」时重试，超时 / 5xx 不重发；
 * - 重试次数、退避延迟按方法与显式配置走；
 * - 主动取消不重试。
 */
import { AbortError, ChengziApiError } from 'chengzi-agent-sdk/browser'
import {
  classifySdkError,
  retryable,
  retryDelayMs,
  retryLimit
} from '../src/renderer/src/lib/retry.ts'

let failed = 0

function check(name, fn) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${label}: 期望 ${b}，实际 ${a}`)
}

function apiError(status, { code = -1, message = `HTTP ${status}` } = {}) {
  return new ChengziApiError({ code, msg: message, status, path: '/test' })
}

// ---------- 错误分类 ----------

check('业务错误归类为 business', () => {
  eq(classifySdkError(apiError(200, { code: 1, message: '模型余额不足' })), 'business', 'kind')
})

check('429 归类为 ratelimit', () => {
  eq(classifySdkError(apiError(429)), 'ratelimit', 'kind')
})

check('5xx 归类为 server', () => {
  for (const status of [500, 502, 503, 504]) {
    eq(classifySdkError(apiError(status)), 'server', `status ${status}`)
  }
})

check('其余 4xx 归类为 client', () => {
  for (const status of [400, 401, 403, 404, 422]) {
    eq(classifySdkError(apiError(status)), 'client', `status ${status}`)
  }
})

check('超时文案归类为 timeout', () => {
  eq(
    classifySdkError(apiError(0, { message: 'timeout of 15000ms exceeded' })),
    'timeout',
    'timeout of'
  )
  eq(classifySdkError(apiError(0, { message: '请求超时' })), 'timeout', '请求超时')
})

check('连接级故障归类为 network', () => {
  eq(
    classifySdkError(apiError(0, { message: 'connect ECONNREFUSED 127.0.0.1:8182' })),
    'network',
    'ECONNREFUSED'
  )
  eq(classifySdkError(apiError(0, { message: '无法连接服务器' })), 'network', '无法连接')
})

check('空错误归类为 unknown', () => {
  eq(classifySdkError(null), 'unknown', 'null')
  eq(classifySdkError(new Error('')), 'unknown', '空消息')
})

check('主动取消归类为 client', () => {
  eq(classifySdkError(new AbortError('已停止')), 'client', 'SDK AbortError')
  eq(classifySdkError(new DOMException('已停止', 'AbortError')), 'client', 'DOMException')
})

// ---------- 是否重试 ----------

check('network：读写都可重试', () => {
  eq(retryable('network', true), true, 'GET')
  eq(retryable('network', false), true, 'POST')
})

check('ratelimit：读写都可重试', () => {
  eq(retryable('ratelimit', true), true, 'GET')
  eq(retryable('ratelimit', false), true, 'POST')
})

check('timeout：只有幂等请求重试', () => {
  eq(retryable('timeout', true), true, 'GET')
  eq(retryable('timeout', false), false, 'POST')
})

check('server：只有幂等请求重试', () => {
  eq(retryable('server', true), true, 'GET')
  eq(retryable('server', false), false, 'POST')
})

check('business / client / unknown 不重试', () => {
  eq(retryable('business', true), false, 'business')
  eq(retryable('client', true), false, 'client')
  eq(retryable('unknown', true), false, 'unknown')
})

// ---------- 重试次数 ----------

check('默认次数：GET 2 次，写操作 1 次', () => {
  eq(retryLimit({ method: 'get' }), 2, 'GET')
  eq(retryLimit({}), 2, '缺省 GET')
  eq(retryLimit({ method: 'write' }), 1, 'write')
})

check('显式关闭重试', () => {
  eq(retryLimit({ method: 'write', retry: false }), 0, 'write retry: false')
  eq(retryLimit({ method: 'get', retry: false }), 0, 'GET retry: false')
})

// ---------- 退避延迟 ----------

check('延迟按指数增长，抖动落在 ±20% 区间', () => {
  const base = 600
  for (let attempt = 1; attempt <= 3; attempt++) {
    const expected = base * 2 ** (attempt - 1)
    for (let i = 0; i < 50; i++) {
      const delay = retryDelayMs(attempt)
      if (delay < expected * 0.8 || delay > expected * 1.2) {
        throw new Error(`attempt ${attempt}: ${delay} 超出 [${expected * 0.8}, ${expected * 1.2}]`)
      }
    }
  }
})

check('延迟有下限', () => {
  for (let i = 0; i < 50; i++) {
    if (retryDelayMs(0) < 80) throw new Error('延迟低于 80ms 下限')
  }
})

if (failed > 0) {
  console.log(`\n${failed} 条失败`)
  process.exit(1)
}
console.log('\n全部通过')
