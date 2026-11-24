import type {
  EditorContentSearch,
  EditorDefinitionResult,
  EditorDirEntry,
  EditorFileRead,
  EditorFileSearch,
  EditorFileWrite,
  EditorSearchOptions,
  EditorStat
} from '@shared/editor'

/**
 * 编辑器文件访问的唯一入口。
 *
 * 传输层是两种：文本读写/查询走 IPC（结构化、错误信息完整），
 * 图片/音视频/PDF 预览走只读的 ecfile:// 协议（原生元素直接吃 URL、支持 Range）。
 * 组件只认这一层，看不到底下是哪种。
 */

export function fileApi(): Window['api']['editor'] | null {
  return window.api?.editor || null
}

/** rel 的父目录，根目录下返回空串。 */
export function dirOf(rel: string): string {
  const index = rel.lastIndexOf('/')
  return index < 0 ? '' : rel.slice(0, index)
}

/** 相对路径解析成根目录内的 rel；越界（.. 跑出根）返回空串。 */
export function resolveRel(baseRel: string, target: string): string {
  const parts = dirOf(baseRel).split('/').filter(Boolean)
  for (const piece of target.split('/')) {
    if (!piece || piece === '.') continue
    if (piece === '..') {
      if (parts.length === 0) return ''
      parts.pop()
      continue
    }
    parts.push(piece)
  }
  return parts.join('/')
}

/** 是否是需要改写成协议地址的相对引用（排除 http(s)、data、绝对路径、锚点）。 */
export function isRelativeRef(value: string): boolean {
  if (!value) return false
  return !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith('/') && !value.startsWith('#')
}

/** 拼预览地址：协议只认 token，URL 里不出现绝对路径。 */
export function fileUrl(token: string, rel: string): string {
  if (!token) return ''
  const path = rel
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `ecfile://local/${token}/${path}`
}

export const fileService = {
  async rootToken(dir: string): Promise<string> {
    const api = fileApi()
    if (!api || !dir) return ''
    try {
      return await api.rootToken(dir)
    } catch {
      return ''
    }
  },
  async stat(dir: string, rel: string): Promise<EditorStat> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用' }
    try {
      return await api.stat(dir, rel)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  },
  async readText(dir: string, rel: string): Promise<EditorFileRead> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用' }
    try {
      return await api.readFile(dir, rel)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  },
  async save(dir: string, rel: string, content: string): Promise<EditorFileWrite> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用' }
    try {
      return await api.writeFile(dir, rel, content)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  },
  async listDir(dir: string, rel: string): Promise<EditorDirEntry[]> {
    const api = fileApi()
    if (!api) return []
    return api.listDir(dir, rel)
  },
  async searchFiles(dir: string, query: string, limit = 60): Promise<EditorFileSearch> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用', items: [] }
    try {
      return await api.searchFiles(dir, query, limit)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), items: [] }
    }
  },
  async searchContent(
    dir: string,
    query: string,
    options?: EditorSearchOptions
  ): Promise<EditorContentSearch> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用', items: [] }
    try {
      return await api.searchContent(dir, query, options)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), items: [] }
    }
  },
  async definition(
    dir: string,
    rel: string,
    word: string,
    line?: number
  ): Promise<EditorDefinitionResult> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用' }
    try {
      return await api.definition(dir, rel, word, line)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  },
  async openExternal(dir: string, rel: string): Promise<{ ok: boolean; error?: string }> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用' }
    try {
      return await api.openExternal(dir, rel)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  },

  /** 在系统文件管理器中定位：目录直接打开，文件打开父目录并选中。 */
  async openInFolder(dir: string, rel: string): Promise<{ ok: boolean; error?: string }> {
    const api = fileApi()
    if (!api) return { ok: false, error: '桌面端不可用' }
    try {
      return await api.openInFolder(dir, rel)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}
