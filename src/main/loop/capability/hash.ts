import { createHash } from 'crypto'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

/** 单个文件的 sha256，前缀 sha256:。用于判断「原件更新了」和「副本被本地改过」。 */
export function hashFile(file: string): string {
  return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`
}

/** 目录的内容哈希：按相对路径排序，把每个文件的相对路径、大小与哈希串起来再哈希。忽略隐藏文件。 */
export function hashDir(dir: string): string {
  const parts: string[] = []
  const walk = (current: string): void => {
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const abs = join(current, entry.name)
      if (entry.isDirectory()) walk(abs)
      else if (entry.isFile()) {
        const rel = abs.slice(dir.length + 1).split('\\').join('/')
        parts.push(`${rel}\t${statSync(abs).size}\t${hashFile(abs)}`)
      }
    }
  }
  walk(dir)
  return `sha256:${createHash('sha256').update(parts.join('\n')).digest('hex')}`
}

/** 目录占用：文件数与总字节数。 */
export function dirStat(dir: string): { fileCount: number; size: number } {
  const out = { fileCount: 0, size: 0 }
  const walk = (current: string): void => {
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const abs = join(current, entry.name)
      if (entry.isDirectory()) walk(abs)
      else if (entry.isFile()) {
        try {
          out.fileCount += 1
          out.size += statSync(abs).size
        } catch {
          // 读取途中被移除的文件跳过
        }
      }
    }
  }
  walk(dir)
  return out
}
