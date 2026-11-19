import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import type { HTTPProxyRequestPayload, LoopProxyFrame } from '../../shared/loop'

/**
 * 局域网模型供应商隧道的本机代发实现（不依赖 Electron，便于单独验证）。
 *
 * 协议：响应头帧 → 响应体分块 × N → 终止帧；失败时只回一帧带 error 的结果。
 * 只允许本机 / 局域网目标，避免被当作公网代理跳板。
 */

/** 响应体分块大小。 */
export const CHUNK_SIZE = 32 * 1024
/** 两次数据之间的最大空闲时间，与服务端 streamIdleTimeout 对齐。 */
export const IDLE_MS = 120_000

/** 逐跳头不转发：由本机连接重新生成。 */
const HOP_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'accept-encoding',
  'keep-alive',
  'proxy-connection',
  'upgrade'
])

/** 协议里用 "; " 拼接多值头；这几项发出去时要还原成数组。 */
const MULTI_VALUE_HEADERS = new Set(['cookie', 'set-cookie'])

export interface ProxyHandlers {
  /** 回一帧；done 为 true 表示本次调用结束。 */
  emit: (frame: LoopProxyFrame, done?: boolean) => void
  /** 返回取消函数；外部关连接时调用。 */
  onCancel?: (cancel: () => void) => void
}

/** 执行一次隧道请求，帧通过 handlers.emit 逐条回传。 */
export function runProxy(request: HTTPProxyRequestPayload, handlers: ProxyHandlers): void {
  let finished = false
  let req: http.ClientRequest | null = null

  const finish = (frame: LoopProxyFrame = { type: 'http_proxy_result', payload: {} }): void => {
    if (finished) return
    finished = true
    handlers.emit(frame, true)
  }

  const fail = (message: string): void => {
    finish({ type: 'http_proxy_result', payload: {}, error: message })
  }

  handlers.onCancel?.(() => {
    if (finished) return
    finished = true
    req?.destroy()
  })

  let target: URL
  try {
    target = new URL(request.url)
  } catch {
    fail('请求地址无效')
    return
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    fail('只支持 http / https')
    return
  }
  if (!isLocalTarget(target)) {
    fail('拒绝代理到公网地址')
    return
  }

  const body = request.body ? Buffer.from(request.body, 'base64') : Buffer.alloc(0)
  const mod = target.protocol === 'https:' ? https : http

  req = mod.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method: request.method,
      headers: requestHeaders(request.headers),
      // 直连：不使用系统代理，也不复用全局连接池。
      agent: false
    },
    (res) => {
      if (finished) {
        res.resume()
        return
      }
      res.setTimeout(IDLE_MS, () => {
        res.destroy(new Error('隧道响应超时'))
      })
      handlers.emit({
        type: 'http_proxy_result',
        payload: {
          statusCode: res.statusCode ?? 502,
          headers: responseHeaders(res.rawHeaders)
        }
      })
      let buffer: Buffer = Buffer.alloc(0)
      const flush = (force: boolean): void => {
        while (buffer.length >= CHUNK_SIZE || (force && buffer.length > 0)) {
          const size = Math.min(CHUNK_SIZE, buffer.length)
          const piece = buffer.subarray(0, size)
          buffer = buffer.subarray(size)
          handlers.emit({
            type: 'http_proxy_chunk',
            payload: { data: piece.toString('base64') }
          })
        }
      }
      res.on('data', (chunk: Buffer) => {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
        // SSE 等流式响应要边收边发，不能攒满分块再回。
        flush(true)
      })
      res.on('end', () => {
        flush(true)
        finish()
      })
      res.on('error', (err) => {
        fail(errorText(err))
      })
      res.on('aborted', () => {
        fail('响应被中断')
      })
    }
  )

  req.setTimeout(IDLE_MS, () => {
    req?.destroy(new Error('隧道请求超时'))
  })
  req.on('error', (err) => {
    // 主动取消时 finished 已置位，不再回帧。
    if (finished) return
    fail(errorText(err))
  })
  if (body.length > 0) req.write(body)
  req.end()
}

/** 组装发往目标服务的请求头：去掉逐跳头，多值头拆回数组。 */
function requestHeaders(raw: Record<string, string> | undefined): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(raw || {})) {
    const lower = name.toLowerCase()
    if (HOP_HEADERS.has(lower)) continue
    if (MULTI_VALUE_HEADERS.has(lower)) {
      const list = splitValues(value)
      if (list.length) headers[name] = list
      continue
    }
    headers[name] = value
  }
  return headers
}

/** 回传响应头：多值用 "; " 拼接，保留首次出现的键名大小写。 */
function responseHeaders(raw: string[]): Record<string, string> {
  const out = new Map<string, { name: string; values: string[] }>()
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i]
    const key = name.toLowerCase()
    const entry = out.get(key)
    if (entry) entry.values.push(raw[i + 1])
    else out.set(key, { name, values: [raw[i + 1]] })
  }
  const headers: Record<string, string> = {}
  for (const { name, values } of out.values()) headers[name] = values.join('; ')
  return headers
}

/** 协议里用 "; " 拼接多值头，这里拆回去。 */
function splitValues(value: string): string[] {
  if (!value) return []
  return value
    .split('; ')
    .map((item) => item.trim())
    .filter(Boolean)
}

/** 与服务端 IsPrivateURL 对齐：localhost / .local / 环回 / 私网 / 链路本地。 */
export function isLocalTarget(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host) return false
  const lower = host.toLowerCase()
  if (lower === 'localhost' || lower.endsWith('.local')) return true
  const version = isIP(host)
  if (version === 4) {
    const parts = host.split('.').map((item) => Number(item))
    const [a = 0, b = 0] = parts
    if (a === 127) return true
    if (a === 10) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 169 && b === 254) return true
    if (a === 0) return true
    return false
  }
  if (version === 6) {
    if (lower === '::1') return true
    if (lower.startsWith('fe80:')) return true
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true
    // IPv4 映射地址，例如 ::ffff:192.168.1.2
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
    if (mapped) return isLocalTarget(new URL(`http://${mapped[1]}`))
    return false
  }
  return false
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || '请求失败'
  return String(err || '请求失败')
}
