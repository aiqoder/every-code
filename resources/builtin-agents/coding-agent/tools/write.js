'use strict'

const { runWrite } = require('../lib/write')

module.exports = {
  name: 'write',
  description: '写入或覆盖文件，必要时创建父目录',
  parameters: [
    { name: 'path', type: 'string', description: '文件路径，相对工作目录或绝对路径', required: true },
    { name: 'content', type: 'string', description: '写入的全文', required: true }
  ],
  async run(args, ctx) {
    return runWrite(args, ctx.workspace)
  }
}
