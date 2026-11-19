'use strict'

const { runWebFetch } = require('../lib/webfetch')

module.exports = {
  name: 'webfetch',
  description: '抓取 http 或 https 页面并返回文本。HTML 会转成 Markdown，超时 30 秒，体积上限约 1MB',
  parameters: [{ name: 'url', type: 'string', description: '要抓取的地址', required: true }],
  async run(args) {
    return runWebFetch(args)
  }
}
