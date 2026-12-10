/**
 * 通过 CDP 读取每个页面（主窗口 / 各浏览器标签）的 JS 堆占用。
 * 只连只读的 Runtime 域，不会改动页面。
 */
const http = require('http')

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => {
          try {
            resolve(JSON.parse(body))
          } catch (e) {
            reject(e)
          }
        })
      })
      .on('error', reject)
  })
}

function cdp(wsUrl, id, method, params = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error('timeout'))
    }, 5000)
    ws.onopen = () => ws.send(JSON.stringify({ id, method, params }))
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id !== id) return
      clearTimeout(timer)
      ws.close()
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
    ws.onerror = (e) => {
      clearTimeout(timer)
      reject(e)
    }
  })
}

;(async () => {
  const port = process.argv[2] || '51930'
  const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`)
  for (const target of targets) {
    if (target.type !== 'page') continue
    try {
      const heap = await cdp(target.webSocketDebuggerUrl, 1, 'Runtime.getHeapUsage')
      const dom = await cdp(target.webSocketDebuggerUrl, 2, 'Runtime.evaluate', {
        expression: 'document.getElementsByTagName("*").length',
        returnByValue: true
      })
      console.log(
        `${(target.title || '').slice(0, 18).padEnd(20)} ${target.url.slice(0, 34).padEnd(36)} ` +
          `JS 堆 ${(heap.usedSize / 1024 / 1024).toFixed(1)}MB / ${(
            heap.totalSize /
            1024 /
            1024
          ).toFixed(1)}MB   节点 ${String(dom.result.value).padStart(6)}`
      )
    } catch (error) {
      console.log(`${(target.title || '').slice(0, 18).padEnd(20)} 读取失败：${error.message}`)
    }
  }
})()
