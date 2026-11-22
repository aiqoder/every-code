/**
 * 测试用旧版 HTTP+SSE MCP Server（2024-11-05 规范）：
 * GET /sse 建流，POST /messages 发消息，暴露一个 add 工具。
 * 启动后向 stdout 打印 PORT=<端口>，供测试拿到地址。
 */
import { createServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server(
  { name: 'fixture-sse', version: '1.0.0' },
  { capabilities: { tools: {} } }
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'add',
      description: '两数相加',
      inputSchema: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b']
      }
    }
  ]
}))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const args = request.params.arguments || {}
  return { content: [{ type: 'text', text: String(Number(args.a) + Number(args.b)) }] }
})

let transport = null
const http = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname
  if (req.method === 'GET' && path === '/sse') {
    transport = new SSEServerTransport('/messages', res)
    await server.connect(transport)
    return
  }
  if (req.method === 'POST' && path === '/messages') {
    let body = ''
    for await (const chunk of req) body += chunk
    await transport.handlePostMessage(req, res, JSON.parse(body || '{}'))
    return
  }
  res.statusCode = 404
  res.end()
})

http.listen(0, '127.0.0.1', () => {
  console.log(`PORT=${http.address().port}`)
})
