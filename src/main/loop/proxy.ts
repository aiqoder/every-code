import { ipcMain, type WebContents } from 'electron'
import type { HTTPProxyRequestPayload } from '../../shared/loop'
import { redactOutbound } from './package/redact'
import { runProxy } from './proxyTransport'

/**
 * 局域网模型供应商隧道（http_proxy_*）的 IPC 外壳。
 * 代发实现在 proxyTransport.ts，这里只负责把帧转给渲染进程的 WebSocket。
 */

const active = new Map<string, () => void>()

export function registerHttpProxy(): void {
  ipcMain.handle('loop:http-proxy-start', (event, key: unknown, payload: unknown) => {
    start(event.sender, String(key || ''), payload)
  })
  ipcMain.on('loop:http-proxy-cancel', (_event, key: unknown) => {
    active.get(String(key || ''))?.()
  })
}

function start(sender: WebContents, key: string, raw: unknown): void {
  if (!key) return
  runProxy(asRequest(raw), {
    emit: (frame, done = false) => {
      if (sender.isDestroyed()) return
      sender.send(
        'loop:http-proxy-frame',
        key,
        frame.error ? { ...frame, error: redactOutbound(frame.error) } : frame,
        done
      )
      if (done) active.delete(key)
    },
    onCancel: (cancel) =>
      active.set(key, () => {
        cancel()
        active.delete(key)
      })
  })
}

function asRequest(raw: unknown): HTTPProxyRequestPayload {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const method = String(record.method || 'GET').toUpperCase()
  return {
    url: typeof record.url === 'string' ? record.url : '',
    method: /^[A-Z]+$/.test(method) ? method : 'GET',
    headers:
      record.headers && typeof record.headers === 'object'
        ? (record.headers as Record<string, string>)
        : {},
    body: typeof record.body === 'string' ? record.body : ''
  }
}
