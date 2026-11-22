/**
 * 测试用最小 MCP stdio Server：只暴露一个 add 工具。
 * 供 tests/mcp-manager.test.mjs 验证主进程 McpManager 的连接/目录/调用链路。
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server(
  { name: 'fixture-add', version: '1.0.0' },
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
  if (request.params.name !== 'add') {
    return {
      content: [{ type: 'text', text: `unknown tool ${request.params.name}` }],
      isError: true
    }
  }
  return { content: [{ type: 'text', text: String(Number(args.a) + Number(args.b)) }] }
})

await server.connect(new StdioServerTransport())
