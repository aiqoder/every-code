/**
 * 变更列表的「忽略」清单。
 *
 * 只影响 Git 面板里「变更」的显示，不写 .gitignore、不改动仓库：
 * 被忽略的路径不再出现在变更列表，需要时可以逐条恢复。
 * 按工作目录存在 localStorage 里，目录项以 / 结尾，匹配其下所有文件。
 */

const KEY = 'everybuddy.git.hidden'
/** 最多记住多少个工作目录，超出的按最近使用时间淘汰。 */
const MAX_DIRS = 20
/** 单个仓库最多记多少条，防止把 localStorage 撑爆。 */
const MAX_ITEMS = 300
const MAX_PATH_LEN = 512

interface StoredHidden {
  items: string[]
  at: number
}
type StoredStore = Record<string, StoredHidden>

/** 统一路径写法：反斜杠转 /，去掉开头的 /，但保留结尾的 /（目录标记）。 */
export function normalizeHiddenPath(rel: string): string {
  const isDir = /[/\\]$/.test(rel)
  const base = rel.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (!base) return ''
  return isDir ? `${base}/` : base
}

/** 把一次「忽略」操作的目标转成清单里的条目：目录补尾 /，文件原样。 */
export function toHiddenEntry(rel: string, isDir: boolean): string {
  const base = rel.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (!base || base.length > MAX_PATH_LEN) return ''
  return isDir ? `${base}/` : base
}

/** 条目在清单里能收起哪些已有项：目录项顺带收掉它下面已单独列出的文件。 */
function absorbedBy(entry: string, item: string): boolean {
  if (!entry.endsWith('/')) return false
  return item === entry || item.startsWith(entry)
}

/** 加一条；重复的去掉，目录项吸收其下已存在的子项。 */
export function addHiddenEntry(list: string[], entry: string): string[] {
  if (!entry) return list
  const next = list.filter((item) => item !== entry && !absorbedBy(entry, item))
  next.push(entry)
  return next.length > MAX_ITEMS ? next.slice(next.length - MAX_ITEMS) : next
}

/** 删一条；不存在时原样返回。 */
export function removeHiddenEntry(list: string[], entry: string): string[] {
  if (!entry) return list
  return list.filter((item) => item !== entry)
}

/**
 * 判断某条变更是否该隐藏。
 *
 * rel 来自 git status（不含尾 /）；清单里的目录项要匹配它下面所有层级。
 */
export function isHidden(rel: string, entries: string[]): boolean {
  const path = rel
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/+$/, '')
  if (!path) return false
  for (const entry of entries) {
    if (!entry) continue
    if (entry.endsWith('/')) {
      const dir = entry.slice(0, -1)
      if (dir && (path === dir || path.startsWith(`${dir}/`))) return true
    } else if (entry === path) {
      return true
    }
  }
  return false
}

function storage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null
  } catch {
    // 隐私模式 / 无 localStorage 的环境：忽略清单退化成不记忆
    return null
  }
}

function cleanItems(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const items: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const entry = normalizeHiddenPath(raw)
    if (!entry || entry.length > MAX_PATH_LEN) continue
    if (items.includes(entry)) continue
    items.push(entry)
    if (items.length >= MAX_ITEMS) break
  }
  return items
}

function readStore(): StoredStore {
  const store: StoredStore = {}
  const ls = storage()
  if (!ls) return store
  try {
    const raw = ls.getItem(KEY)
    if (!raw) return store
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return store
    for (const [dir, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof dir !== 'string' || !dir) continue
      if (!value || typeof value !== 'object') continue
      const entry = value as Record<string, unknown>
      store[dir] = {
        items: cleanItems(entry.items),
        at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0
      }
    }
    return store
  } catch {
    // 内容坏了就当没有，不影响面板
    return {}
  }
}

function writeStore(store: StoredStore): void {
  const ls = storage()
  if (!ls) return
  try {
    ls.setItem(KEY, JSON.stringify(store))
  } catch {
    // 配额满：放弃记忆，忽略仍在本轮生效
  }
}

/** 读取某个工作目录的忽略清单；没有记录时返回空数组。 */
export function loadHidden(dir: string): string[] {
  if (!dir) return []
  return readStore()[dir]?.items || []
}

/** 写入某个工作目录的忽略清单，并顺手淘汰太久没用的目录。 */
export function saveHidden(dir: string, items: string[]): void {
  if (!dir) return
  const store = readStore()
  const cleaned = cleanItems(items)
  if (!cleaned.length) delete store[dir]
  else store[dir] = { items: cleaned, at: Date.now() }
  const keep = Object.entries(store)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_DIRS)
  writeStore(Object.fromEntries(keep))
}
