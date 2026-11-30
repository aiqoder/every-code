import { readApiBase, readApiKey } from '@/lib/sessionConfig'
import { syncMcpAll } from '@/lib/mcpSync'
import {
  LoopType,
  clientToolNamesOf,
  type ClientInventoryPayload,
  type HTTPProxyRequestPayload,
  type LoopMessage
} from '../../../shared/loop'

export type SocketStatus = 'idle' | 'open' | 'connecting' | 'closed'

export interface ClientSocket {
  close: () => void
}

/**
 * 前端直连 /clients/ws。
 * 工具与技能帧交给主进程 loop 执行，再把结果原样回写。
 */
export function openClientSocket(
  clientId: string,
  onStatus: (status: SocketStatus) => void
): ClientSocket {
  let socket: WebSocket | null = null
  let closed = false
  let retry = 2000
  let timer = 0
  // 本机名只取一次；取不到就按空名称连接，服务端会保留库里已有的名字。
  let hostName = ''
  let hostNamePromise: Promise<void> | null = null

  const ensureHostName = (): Promise<void> => {
    if (hostName) return Promise.resolve()
    if (!hostNamePromise) {
      hostNamePromise = (async () => {
        try {
          const name = await window.api?.loop?.hostname?.()
          if (name) hostName = String(name)
        } catch {
          // 忽略：设备名只影响展示
        }
      })()
    }
    return hostNamePromise
  }

  const connect = (): void => {
    if (closed) return
    const apiKey = readApiKey()
    if (!apiKey || !clientId) {
      onStatus('idle')
      return
    }
    onStatus('connecting')
    void ensureHostName().then(() => {
      if (closed || socket) return
      openSocket(apiKey)
    })
  }

  const openSocket = (apiKey: string): void => {
    const url = socketUrl(apiKey, clientId, hostName)
    const ws = new WebSocket(url)
    socket = ws
    ws.onopen = () => {
      retry = 2000
      onStatus('open')
      // 上线即上报本机工具清单：服务端据此决定暴露哪些客户端执行工具，
      // 避免把本机没有实现的工具交给模型后才报「未知工具」。
      void reportInventory(ws)
      // 上线顺带对齐本机连接器（MCP）连接；失败不影响 WS。
      void syncMcpAll().catch(() => {})
    }
    ws.onclose = () => {
      cancelProxy(ws)
      if (socket === ws) socket = null
      if (closed) {
        onStatus('closed')
        return
      }
      onStatus('connecting')
      timer = window.setTimeout(connect, retry)
      retry = Math.min(retry * 2, 30_000)
    }
    ws.onerror = () => {
      ws.close()
    }
    ws.onmessage = (event) => {
      void handleFrame(ws, event.data)
    }
  }

  connect()
  return {
    close: () => {
      closed = true
      window.clearTimeout(timer)
      socket?.close()
      socket = null
      onStatus('closed')
    }
  }
}

/**
 * 上报本机实现了哪些客户端执行类工具。服务端只用名字决定「预定义客户端工具能不能挂载」，
 * 依赖 / 插件的工具另有通道，不进清单。失败不影响连接：服务端没收到清单时按
 * 「在线即可用」处理，与旧客户端行为一致。
 */
async function reportInventory(ws: WebSocket): Promise<void> {
  const api = window.api?.loop
  if (!api?.listInventory) return
  try {
    const inventory = await api.listInventory()
    const tools = clientToolNamesOf((inventory.tools ?? []).map((tool) => tool.name))
    // 一个客户端工具都没有时也要发：空清单表示「本机确实没有」，服务端据此隐藏全部
    // 客户端工具；不发则服务端按旧客户端的「在线即可用」处理，反而会挂上不存在的工具。
    const payload: ClientInventoryPayload = {
      tools: tools.map((name) => ({ name })),
      // 运行环境随清单一起同步；服务端用它写系统提示词首行。
      os: inventory.system?.os,
      osVersion: inventory.system?.osVersion,
      arch: inventory.system?.arch
    }
    send(ws, { type: LoopType.clientInventory, payload })
  } catch {
    // 清单读不到就沿用服务端的兼容行为，不阻断工具调用。
  }
}

async function handleFrame(ws: WebSocket, raw: unknown): Promise<void> {
  let message: LoopMessage
  try {
    message = JSON.parse(String(raw)) as LoopMessage
  } catch {
    return
  }
  if (message.type === LoopType.ping) {
    send(ws, { type: LoopType.pong, id: message.id })
    return
  }
  if (message.type === LoopType.pong || message.type === LoopType.error) return
  if (message.type === LoopType.httpProxyRequest) {
    void proxyRequest(ws, message)
    return
  }
  if (!window.api?.loop) return
  try {
    const reply = await window.api.loop.dispatch(message)
    send(ws, reply)
  } catch (err) {
    send(ws, {
      type: LoopType.error,
      id: message.id,
      error: err instanceof Error ? err.message : String(err)
    })
  }
}

/** 每条连接上仍在进行的隧道调用：key → 取消监听的回调。连接关闭时统一释放。 */
const pendingProxy = new WeakMap<WebSocket, Map<string, () => void>>()
let proxySeq = 0

/** 处理 http_proxy_request：交给主进程代发，把每帧原样回写到 WebSocket。 */
function proxyRequest(ws: WebSocket, message: LoopMessage): void {
  const api = window.api?.loop
  const id = message.id || ''
  if (!api?.startHttpProxy || !api.onHttpProxyFrame) {
    send(ws, {
      type: LoopType.httpProxyResult,
      id,
      error: '当前客户端不支持 HTTP 隧道'
    })
    return
  }
  const payload = asProxyPayload(message.payload)
  if (!payload) {
    send(ws, { type: LoopType.httpProxyResult, id, error: '隧道请求参数无效' })
    return
  }
  proxySeq += 1
  const key = `${id || 'proxy'}:${proxySeq}`
  const pending = pendingProxy.get(ws) || new Map<string, () => void>()
  pendingProxy.set(ws, pending)

  const release = api.onHttpProxyFrame((frameKey, frame, done) => {
    if (frameKey !== key) return
    if (frame) {
      send(ws, { type: frame.type, id, payload: frame.payload, error: frame.error })
    }
    if (done) {
      release()
      pending.delete(key)
    }
  })
  pending.set(key, release)

  void api.startHttpProxy(key, payload).catch((err: unknown) => {
    send(ws, {
      type: LoopType.httpProxyResult,
      id,
      error: err instanceof Error ? err.message : String(err)
    })
    release()
    pending.delete(key)
  })
}

function cancelProxy(ws: WebSocket): void {
  const pending = pendingProxy.get(ws)
  if (!pending) return
  for (const [key, release] of pending) {
    window.api?.loop?.cancelHttpProxy?.(key)
    release()
  }
  pendingProxy.delete(ws)
}

function asProxyPayload(raw: unknown): HTTPProxyRequestPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.url !== 'string' || !record.url) return null
  const headers =
    record.headers && typeof record.headers === 'object' && !Array.isArray(record.headers)
      ? (record.headers as Record<string, string>)
      : undefined
  return {
    url: record.url,
    method: typeof record.method === 'string' && record.method ? record.method : 'GET',
    headers,
    body: typeof record.body === 'string' ? record.body : ''
  }
}

const listeners = new Set<(status: SocketStatus) => void>()
const openWaiters = new Set<() => void>()
let shared: ClientSocket | null = null
let holders = 0
let current: SocketStatus = 'idle'

function publish(status: SocketStatus): void {
  const next = holders <= 0 ? 'idle' : status
  current = next
  for (const listener of listeners) listener(next)
  if (next === 'open') {
    const waiting = [...openWaiters]
    openWaiters.clear()
    for (const waiter of waiting) waiter()
  }
}

/** 多个页面共用一条连接。最后一个调用方释放后才关闭。 */
export function retainClientSocket(
  clientId: string,
  onStatus: (status: SocketStatus) => void
): () => void {
  listeners.add(onStatus)
  onStatus(current)
  holders += 1
  if (!shared) shared = openClientSocket(clientId, publish)
  let released = false
  return () => {
    if (released) return
    released = true
    listeners.delete(onStatus)
    holders -= 1
    if (holders <= 0) {
      holders = 0
      const closing = shared
      shared = null
      closing?.close()
      publish('idle')
    }
  }
}

export function clientSocketOpened(timeoutMs = 8000): Promise<void> {
  if (current === 'open') return Promise.resolve()
  return new Promise((resolve, reject) => {
    let timer = 0
    const finish = (): void => {
      window.clearTimeout(timer)
      openWaiters.delete(finish)
      resolve()
    }
    timer = window.setTimeout(() => {
      openWaiters.delete(finish)
      reject(new Error('客户端连接未就绪'))
    }, timeoutMs)
    openWaiters.add(finish)
  })
}

function send(ws: WebSocket, message: LoopMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return
  ws.send(JSON.stringify(message))
}

function socketUrl(apiKey: string, clientId: string, clientName = ''): string {
  const base = readApiBase()
  let http = `${base}/clients/ws?api_key=${encodeURIComponent(apiKey)}&clientId=${encodeURIComponent(clientId)}`
  if (clientName) http += `&clientName=${encodeURIComponent(clientName)}`
  if (http.startsWith('https://')) return `wss://${http.slice('https://'.length)}`
  if (http.startsWith('http://')) return `ws://${http.slice('http://'.length)}`
  return http
}
