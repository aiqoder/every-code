import type { BuiltinToolDefinition } from '../../types'
import { runWebFetch } from '../lib/webfetch'

export const webFetchTool: BuiltinToolDefinition = {
  name: 'webfetch',
  version: '1.0.0',
  description:
    '抓取 http 或 https 页面并返回文本。HTML 会转成 Markdown，超时 30 秒，体积上限约 1MB',
  parameters: [{ name: 'url', type: 'string', description: '要抓取的地址', required: true }],
  run(args) {
    return runWebFetch(args)
  }
}
