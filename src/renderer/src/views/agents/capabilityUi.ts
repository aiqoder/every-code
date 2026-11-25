import type { LoopPackage } from '@shared/loop'
import type { StoreItem, StoreVersion } from '@shared/capability'

/** 能力中心页面共用的小工具：体积、时间、版本比较、更新说明排版。 */

export function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

/** 11-24 这种短日期；跨年时带上年份。 */
export function shortDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const sameYear = date.getFullYear() === new Date().getFullYear()
  const md = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  return sameYear ? md : `${date.getFullYear()}-${md}`
}

export function versionGreater(a: string, b: string): boolean {
  const left = String(a || '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
  const right = String(b || '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

/** 已安装包里能对应上商店条目的那个；目录名与 slug 不一致时退回按名称匹配。 */
export function storeItemOf(pkg: LoopPackage, items: StoreItem[]): StoreItem | undefined {
  return items.find((item) => item.slug === pkg.id) || items.find((item) => item.name === pkg.name)
}

export interface UpdateHint {
  item: StoreItem
  latest: StoreVersion
  installedVersion: string
}

/** 有可用更新时返回目标版本；商店里没有、已是最新、版本相同都返回 null。 */
export function updateHint(
  pkg: LoopPackage,
  items: StoreItem[]
): { item: StoreItem; latest: StoreVersion } | null {
  const item = storeItemOf(pkg, items)
  const latest = item?.latest
  if (!item || !latest || latest.status !== 'published') return null
  return versionGreater(latest.version, pkg.version) ? { item, latest } : null
}

export interface NoteGroup {
  title: string
  items: string[]
}

/** 更新说明按 `## 新增` / `- 条目` 拆开；没有标题时整段作为一组。 */
export function parseNotes(notes: string): NoteGroup[] {
  const lines = String(notes || '').split(/\r?\n/)
  const groups: NoteGroup[] = []
  let current: NoteGroup | null = null
  const push = (): NoteGroup => {
    if (!current) {
      current = { title: '', items: [] }
      groups.push(current)
    }
    return current
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    const heading = line.match(/^#{1,4}\s*(.*)$/)
    if (heading) {
      current = { title: heading[1].trim(), items: [] }
      groups.push(current)
      continue
    }
    const item = line.match(/^[-*+]\s+(.*)$/)
    if (item) {
      push().items.push(item[1].trim())
      continue
    }
    push().items.push(line)
  }
  return groups.filter((group) => group.title || group.items.length > 0)
}
