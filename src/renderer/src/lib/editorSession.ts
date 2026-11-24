/**
 * 编辑器会话记忆：按工作目录记住文件树的展开节点、打开过的标签和选中文件。
 *
 * 只存路径，不存正文：重开时一律按磁盘上的最新内容加载，避免把旧草稿当成文件内容。
 * 所有目录共用一个 localStorage 键，按最近使用时间淘汰，防止无限增长。
 */

export interface EditorSessionSnapshot {
  /** 已展开的目录（相对工作目录，/ 分隔）。 */
  expanded: string[]
  /** 打开过的文件标签，按打开顺序。 */
  tabs: string[]
  /** 最后选中的文件。 */
  activeRel: string
}

const KEY = 'everybuddy.editor.sessions'
/** 最多记住多少个工作目录，超出的按最近使用时间淘汰。 */
const MAX_DIRS = 12
const MAX_EXPANDED = 400
const MAX_TABS = 20
const MAX_PATH_LEN = 512

type StoredSession = EditorSessionSnapshot & { at: number }
type StoredStore = Record<string, StoredSession>

/** 统一路径写法：反斜杠转 /、去掉结尾的分隔符。 */
export function normalizeRel(rel: string): string {
  return rel.replace(/\\/g, '/').replace(/\/+$/, '')
}

function pathList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return []
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const rel = normalizeRel(item)
    if (!rel || rel.length > MAX_PATH_LEN) continue
    if (items.includes(rel)) continue
    items.push(rel)
    if (items.length >= limit) break
  }
  return items
}

function readStore(): StoredStore {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const store: StoredStore = {}
    for (const [dir, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!dir || typeof dir !== 'string') continue
      if (!value || typeof value !== 'object') continue
      const entry = value as Record<string, unknown>
      store[dir] = {
        expanded: pathList(entry.expanded, MAX_EXPANDED),
        tabs: pathList(entry.tabs, MAX_TABS),
        activeRel: typeof entry.activeRel === 'string' ? normalizeRel(entry.activeRel) : '',
        at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0
      }
    }
    return store
  } catch {
    // 内容坏了就当没有，不影响编辑器打开
    return {}
  }
}

function writeStore(store: StoredStore): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(store))
  } catch {
    // 配额满或隐私模式：放弃记忆，下次照常打开
  }
}

/** 读取某个工作目录上次的会话；没有记录时返回 null。 */
export function loadEditorSession(dir: string): EditorSessionSnapshot | null {
  if (!dir) return null
  const entry = readStore()[dir]
  if (!entry) return null
  return {
    expanded: entry.expanded,
    tabs: entry.tabs,
    activeRel: entry.activeRel
  }
}

/** 写入某个工作目录的会话，并顺手淘汰太久没用的目录。 */
export function saveEditorSession(dir: string, snapshot: EditorSessionSnapshot): void {
  if (!dir) return
  const store = readStore()
  store[dir] = {
    expanded: pathList(snapshot.expanded, MAX_EXPANDED),
    tabs: pathList(snapshot.tabs, MAX_TABS),
    activeRel: normalizeRel(snapshot.activeRel || ''),
    at: Date.now()
  }
  const keep = Object.entries(store)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_DIRS)
  writeStore(Object.fromEntries(keep))
}
