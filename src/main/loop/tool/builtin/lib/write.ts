import * as fs from 'fs'
import * as path from 'path'
import { createPaths } from './paths'

export function runWrite(raw: Record<string, unknown>, workspace: string): string {
  const file = String(raw.path ?? '').trim()
  if (!file) throw new Error('path 不能为空')
  const content = raw.content == null ? '' : String(raw.content)
  const abs = createPaths(workspace).resolveWorkspacePath(file)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf8')
  return `Successfully wrote to ${file}`
}
