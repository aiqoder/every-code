/**
 * 请求重试策略 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/request-retry.test.mjs
 *
 * 盯住三条口径：
 * - 业务错误 / 4xx 绝不重试；
 * - 写操作只在「连接没建立」和「限流」时重试，超时 / 5xx 不重发；
 * - 重试次数、退避延迟按方法与显式配置走。
 */
import {
  classifyRequestError,
  isIdempotentRequest,
  markBusinessError,
  retryBaseDelay,
  retryDelay,
  retryLimit,
  shouldRetry
} from '../src/renderer/src/utils/retry.ts'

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

function httpError(status, extra = {}) {
  return { response: { status }, ...extra }
}

// ---------- 错误分类 ----------

check('业务错误归类为 business', () => {
  const err = markBusinessError(new Error('模型余额不足'))
  eq(classifyRequestError(err), 'business', 'kind')
})

check('429 归类为 ratelimit', () => {
  eq(classifyRequestError(httpError(429)), 'ratelimit', 'kind')
})

check('5xx 归类为 server', () => {
  for (const status of [500, 502, 503, 504]) {
    eq(classifyRequestError(httpError(status)), 'server', `status ${status}`)
  }
})

check('其余 4xx 归类为 client', () => {
  for (const status of [400, 401, 403, 404, 422]) {
    eq(classifyRequestError(httpError(status)), 'client', `status ${status}`)
  }
})

check('ECONNABORTED 归类为 timeout', () => {
  eq(
    classifyRequestError({ code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded' }),
    'timeout',
    'kind'
  )
})

check('超时文案归类为 timeout', () => {
  eq(classifyRequestError(new Error('timeout of 15000ms exceeded')), 'timeout', 'kind')
  eq(classifyRequestError(new Error('请求超时')), 'timeout', 'kind')
})

check('连接级故障归类为 network', () => {
  eq(
    classifyRequestError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:8182' }),
    'network',
    'kind'
  )
  eq(classifyRequestError(new Error('Network Error')), 'network', 'kind')
})

check('空错误归类为 unknown', () => {
  eq(classifyRequestError(null), 'unknown', 'kind')
  eq(classifyRequestError(new Error('')), 'unknown', 'kind')
})

// ---------- 是否重试 ----------

check('幂等判断按方法', () => {
  eq(isIdempotentRequest({ method: 'GET' }), true, 'GET')
  eq(isIdempotentRequest({ method: 'get' }), true, 'get 小写')
  eq(isIdempotentRequest({ method: 'HEAD' }), true, 'HEAD')
  eq(isIdempotentRequest({ method: 'POST' }), false, 'POST')
  eq(isIdempotentRequest({ method: 'PUT' }), false, 'PUT')
  eq(isIdempotentRequest({ method: 'DELETE' }), false, 'DELETE')
  eq(isIdempotentRequest({}), true, '缺省按 GET')
})

check('network：读写都可重试', () => {
  const err = { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }
  eq(shouldRetry(err, { method: 'GET' }), true, 'GET')
  eq(shouldRetry(err, { method: 'POST' }), true, 'POST')
})

check('ratelimit：读写都可重试', () => {
  eq(shouldRetry(httpError(429), { method: 'GET' }), true, 'GET')
  eq(shouldRetry(httpError(429), { method: 'POST' }), true, 'POST')
})

check('timeout：只有幂等请求重试', () => {
  const err = { code: 'ECONNABORTED', message: 'timeout' }
  eq(shouldRetry(err, { method: 'GET' }), true, 'GET')
  eq(shouldRetry(err, { method: 'POST' }), false, 'POST')
})

check('server：只有幂等请求重试', () => {
  eq(shouldRetry(httpError(503), { method: 'GET' }), true, 'GET')
  eq(shouldRetry(httpError(500), { method: 'POST' }), false, 'POST')
  eq(shouldRetry(httpError(502), { method: 'PUT' }), false, 'PUT')
})

check('business / client / unknown 不重试', () => {
  eq(shouldRetry(markBusinessError(new Error('鉴权失败')), { method: 'GET' }), false, 'business')
  eq(shouldRetry(httpError(401), { method: 'GET' }), false, '401')
  eq(shouldRetry(httpError(422), { method: 'POST' }), false, '422 POST')
  eq(shouldRetry(null, { method: 'GET' }), false, 'unknown')
})

check('主动取消的请求不重试', () => {
  const canceled = { code: 'ERR_CANCELED', name: 'CanceledError', message: 'canceled' }
  eq(classifyRequestError(canceled), 'client', 'ERR_CANCELED 分类')
  eq(shouldRetry(canceled, { method: 'GET' }), false, 'GET 取消')
  eq(shouldRetry(canceled, { method: 'POST' }), false, 'POST 取消')
  const abort = new DOMException('已停止', 'AbortError')
  eq(shouldRetry(abort, { method: 'POST' }), false, 'AbortError')
})

// ---------- 重试次数 ----------

check('默认次数：GET 2 次，写操作 1 次', () => {
  eq(retryLimit({ method: 'GET' }), 2, 'GET')
  eq(retryLimit({ method: 'get' }), 2, 'get')
  eq(retryLimit({ method: 'POST' }), 1, 'POST')
  eq(retryLimit({ method: 'DELETE' }), 1, 'DELETE')
})

check('显式配置覆盖默认次数', () => {
  eq(retryLimit({ method: 'POST', retry: false }), 0, 'retry: false')
  eq(retryLimit({ method: 'GET', retry: false }), 0, 'GET retry: false')
  eq(retryLimit({ method: 'POST', retry: 3 }), 3, '数字 3')
  eq(retryLimit({ method: 'GET', retry: { retries: 0 } }), 0, '对象 retries: 0')
  eq(retryLimit({ method: 'POST', retry: { retries: 4 } }), 4, '对象 retries: 4')
})

check('非法次数兜底为 0', () => {
  eq(retryLimit({ method: 'GET', retry: -2 }), 0, '负数')
  eq(retryLimit({ method: 'POST', retry: { retries: -1 } }), 0, '对象负数')
})

check('基础延迟可取显式配置', () => {
  eq(retryBaseDelay({ method: 'POST' }), 600, '默认 600ms')
  eq(retryBaseDelay({ retry: { baseDelay: 200 } }), 200, '显式 200ms')
})

// ---------- 退避延迟 ----------

check('延迟按指数增长，抖动落在 ±20% 区间', () => {
  const base = 600
  for (let attempt = 1; attempt <= 3; attempt++) {
    const expected = base * 2 ** (attempt - 1)
    for (let i = 0; i < 50; i++) {
      const delay = retryDelay(attempt, base)
      if (delay < expected * 0.8 || delay > expected * 1.2) {
        throw new Error(`attempt ${attempt}: ${delay} 超出 [${expected * 0.8}, ${expected * 1.2}]`)
      }
    }
  }
})

check('延迟有下限', () => {
  eq(retryDelay(1, 10), 80, 'base 10 抬到 80ms 下限')
})

if (failed > 0) {
  console.log(`\n${failed} 条失败`)
  process.exit(1)
}
console.log('\n全部通过')
