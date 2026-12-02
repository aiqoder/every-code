import { readdirSync, statSync, unlinkSync } from 'fs'
import { join, resolve, sep } from 'path'
import type { LocalToolItem } from '../../../shared/local'
import { toolsDir } from '../paths'
import { describeToolFile } from '../tool/jsTool'

/** 扫描 <数据根>/tools 下的 .js 文件；单个文件解析失败不影响其它工具。 */
export function listLocalTools(): LocalToolItem[] {
  const root = toolsDir()
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const items: LocalToolItem[] = []
  const names = entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'zh'))
  for (const name of names) {
    if (name === 'README.txt' || name.startsWith('.')) continue
    const entry = entries.find((item) => item.name === name)
    if (!entry?.isFile() || !name.endsWith('.js')) continue
    const file = join(root, name)
    const id = name.slice(0, -3)
    const base = { kind: 'tools' as const, id, path: file }
    try {
      const info = statSync(file)
      const def = describeToolFile(file)
      items.push({
        ...base,
        name: def.name,
        description: def.description,
        toolVersion: def.toolVersion,
        parameters: def.parameters,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
        error: ''
      })
    } catch (err) {
      let size = 0
      let modifiedAt = ''
      try {
        const info = statSync(file)
        size = info.size
        modifiedAt = info.mtime.toISOString()
      } catch {
        // 文件刚好被删掉
      }
      items.push({
        ...base,
        name: '',
        description: '',
        toolVersion: '',
        parameters: [],
        size,
        modifiedAt,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }
  return items
}

/** 删除一个本机工具文件（id 是不带 .js 的文件名）。 */
export function removeLocalTool(id: string): void {
  const name = safeName(id)
  const file = resolve(join(toolsDir(), `${name}.js`))
  if (!isUnder(file, resolve(toolsDir()))) throw new Error('工具路径越界')
  try {
    unlinkSync(file)
  } catch (err) {
    if (isMissing(err)) return
    throw err
  }
}

function safeName(id: string): string {
  const name = String(id || '').trim()
  if (!name || name.includes('/') || name.includes('\\') || name.startsWith('.')) {
    throw new Error(`工具标识无效: ${id}`)
  }
  return name
}

function isUnder(file: string, root: string): boolean {
  return file === root || file.startsWith(root.endsWith(sep) ? root : root + sep)
}

function isMissing(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')
}
