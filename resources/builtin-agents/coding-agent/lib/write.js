'use strict'

const fs = require('fs')
const path = require('path')
const { createPaths } = require('./paths')

function runWrite(raw, workspace) {
  const file = String(raw.path || '').trim()
  if (!file) throw new Error('path 不能为空')
  const content = raw.content == null ? '' : String(raw.content)
  const abs = createPaths(workspace).resolveWorkspacePath(file)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf8')
  return `Successfully wrote to ${file}`
}

module.exports = { runWrite }
