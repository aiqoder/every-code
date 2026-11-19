'use strict'

const path = require('path')

function createPaths(workspace) {
  const root = String(workspace || '').trim()
  function resolveWorkspacePath(input) {
    if (!root) throw new Error('工作目录路径不能为空')
    const rel = String(input || '').trim()
    if (!rel || rel === '.') return path.resolve(root)
    const full = path.isAbsolute(rel) ? rel : path.join(root, rel)
    return path.resolve(full)
  }
  function workspaceRelative(abs) {
    if (!root) return abs
    const rel = path.relative(path.resolve(root), abs)
    if (!rel || rel.startsWith('..')) return abs
    return rel.split('\\').join('/')
  }
  return { resolveWorkspacePath, workspaceRelative }
}

module.exports = { createPaths }
