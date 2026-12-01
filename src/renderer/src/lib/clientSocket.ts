import { syncMcpAll } from '@/lib/mcpSync'
import type { LoopExecutionStatus } from '../../../shared/loop'

/**
 * 执行通道的渲染层外壳。
 *
 * WebSocket 连接、心跳、重连和工具/技能帧分发都已移入主进程的 SDK
 * ExecutionAgent；这里只负责按使用方计数启停连接、把状态传给页面，
 * 并在上线时同步一次本机 MCP 连接。
 */

export type SocketStatus = LoopExecutionStatus

export interface ClientSocket {
  close: () => void
}

/**
 * 打开（或复用）主进程执行通道。clientId 只用于旧版本升级时沿用本机标识。
 */
export function openClientSocket(
  clientId: string,
  onStatus: (status: SocketStatus) => void
): ClientSocket {
  let closed = false
  let synced = false
  const api = window.api?.loop

  const handle = (status: SocketStatus): void => {
    if (closed) return
    if (status !== 'open') synced = false
    onStatus(status)
    // 上线顺带对齐本机连接器（MCP）连接；失败不影响通道。
    if (status === 'open' && !synced) {
      synced = true
      void syncMcpAll().catch(() => undefined)
    }
  }

  const off = api?.onExecutionStatus?.(handle)
  void api
    ?.executionStart?.(clientId)
    .then((status) => handle(status))
    .catch(() => handle('closed'))

  return {
    close: () => {
      if (closed) return
      closed = true
      off?.()
      void api?.executionStop?.().catch(() => undefined)
      onStatus('closed')
    }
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
