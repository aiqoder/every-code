import { ipcMain, shell } from 'electron'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import type {
  EditorDirEntry,
  EditorFileRead,
  EditorFileWrite,
  EditorSearchOptions,
  EditorStat
} from '../../shared/editor'
import { inside, IGNORED_DIRS, kindOf } from './editorFs'
import { definitionOf, searchContent, searchFiles } from './editorIndex'
import { ensureRootToken } from './editorProtocol'

/**
 * 代码编辑器的文件访问 IPC。只服务渲染进程里的编辑器面板，
 * 所有路径必须落在调用方声明的根目录（当前会话目录）内：
 * 先做 resolve 前缀校验，再用 realpath 防符号链接逃逸（见 editorFs.inside）。
 */

const MAX_READ = 2 * 1024 * 1024
const MAX_WRITE = 4 * 1024 * 1024
const MAX_ENTRIES = 2000

function listDir(root: string, rel: string): EditorDirEntry[] {
  const target = inside(root, rel)
  if (!target) throw new Error('路径越界或不存在')
  const stat = statSync(target)
  if (!stat.isDirectory()) throw new Error('不是目录')
  const base = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const entries: EditorDirEntry[] = []
  for (const item of readdirSync(target, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(item.name) || item.isSymbolicLink()) continue
    const isDir = item.isDirectory()
    if (!isDir && !item.isFile()) continue
    let size = 0
    if (!isDir) {
      try {
        size = statSync(`${target}/${item.name}`).size
      } catch {
        size = 0
      }
    }
    entries.push({
      name: item.name,
      rel: base ? `${base}/${item.name}` : item.name,
      dir: isDir,
      size
    })
    if (entries.length >= MAX_ENTRIES) break
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
  return entries
}

function readFile(root: string, rel: string): EditorFileRead {
  const target = inside(root, rel)
  if (!target) return { ok: false, error: '路径越界或不存在' }
  try {
    const stat = statSync(target)
    if (!stat.isFile()) return { ok: false, error: '不是文件' }
    if (stat.size > MAX_READ) return { ok: true, tooLarge: true, size: stat.size }
    // 图片/视频/PDF 之类不进编辑器，交给预览面板走协议，不必读成字符串。
    const kind = kindOf(target).kind
    if (kind !== 'text' && kind !== 'markdown') {
      return { ok: true, binary: true, size: stat.size }
    }
    const buf = readFileSync(target)
    const head = buf.subarray(0, Math.min(buf.length, 8192))
    if (head.includes(0)) return { ok: true, binary: true, size: stat.size }
    return { ok: true, content: buf.toString('utf8'), size: stat.size }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function writeFile(root: string, rel: string, content: string): EditorFileWrite {
  if (!rel.trim()) return { ok: false, error: '缺少文件路径' }
  if (typeof content !== 'string') return { ok: false, error: '内容必须是文本' }
  if (content.length > MAX_WRITE) return { ok: false, error: '内容超过 4MB 上限' }
  const target = inside(root, rel)
  if (!target) return { ok: false, error: '路径越界或不存在' }
  try {
    writeFileSync(target, content, 'utf8')
    return { ok: true, size: Buffer.byteLength(content, 'utf8') }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function statFile(root: string, rel: string): EditorStat {
  const target = inside(root, rel)
  if (!target) return { ok: false, error: '路径越界或不存在' }
  try {
    const stat = statSync(target)
    if (!stat.isFile()) return { ok: false, error: '不是文件' }
    const info = kindOf(target)
    return {
      ok: true,
      kind: info.kind as EditorStat['kind'],
      mime: info.mime,
      size: info.size,
      mtime: info.mtime
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 在系统文件管理器中定位：目录直接打开，文件打开父目录并选中。 */
async function openInFolder(root: string, rel: string): Promise<{ ok: boolean; error?: string }> {
  const target = inside(root, rel)
  if (!target) return { ok: false, error: '路径越界或不存在' }
  try {
    const stat = statSync(target)
    if (stat.isDirectory()) {
      const error = await shell.openPath(target)
      return error ? { ok: false, error } : { ok: true }
    }
    shell.showItemInFolder(target)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function registerEditorIpc(): void {
  ipcMain.handle('editor:list-dir', (_event, root: string, rel: string) =>
    listDir(root, typeof rel === 'string' ? rel : '')
  )
  ipcMain.handle('editor:read-file', (_event, root: string, rel: string) =>
    readFile(root, typeof rel === 'string' ? rel : '')
  )
  ipcMain.handle('editor:write-file', (_event, root: string, rel: string, content: string) =>
    writeFile(root, typeof rel === 'string' ? rel : '', content)
  )
  ipcMain.handle('editor:stat', (_event, root: string, rel: string) =>
    statFile(root, typeof rel === 'string' ? rel : '')
  )
  ipcMain.handle('editor:search-files', (_event, root: string, query: string, limit?: number) =>
    searchFiles(root, typeof query === 'string' ? query : '', limit)
  )
  ipcMain.handle(
    'editor:search-content',
    (_event, root: string, query: string, options?: EditorSearchOptions) =>
      searchContent(root, typeof query === 'string' ? query : '', options || {})
  )
  ipcMain.handle(
    'editor:definition',
    (_event, root: string, rel: string, word: string, line?: number) =>
      definitionOf(root, rel, word, line)
  )
  ipcMain.handle('editor:root-token', (_event, root: string) =>
    ensureRootToken(typeof root === 'string' ? root : '')
  )
  ipcMain.handle('editor:open-external', async (_event, root: string, rel: string) => {
    const target = inside(root, rel)
    if (!target) return { ok: false, error: '路径越界或不存在' }
    const error = await shell.openPath(target)
    return error ? { ok: false, error } : { ok: true }
  })
  ipcMain.handle('editor:open-in-folder', (_event, root: string, rel: string) =>
    openInFolder(typeof root === 'string' ? root : '', typeof rel === 'string' ? rel : '')
  )
}
