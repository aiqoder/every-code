/**
 * 隐藏会话登记表：@ 召唤开出来的子会话真实存在（可审计、可回放），
 * 但不该出现在会话列表、目录侧栏这类「用户自己的会话」位置。
 *
 * 服务端还没有 kind/parent 字段时，客户端先用这份本机登记表过滤。
 * 按 apiBase + clientId 隔离：不同账号/服务端的会话 id 会重复，不能共用一份。
 * 每条记下父会话与登记时间，用于级联删除和孤儿清理。
 */

export interface HiddenEntry {
  /** 归属的主会话 id。 */
  parent: number
  /** 登记时间（毫秒），孤儿清理按它判断过期。 */
  at: number
}

export type HiddenMap = Record<string, HiddenEntry>

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** 登记表的 localStorage 键：按账号与接口地址隔离。 */
export function hiddenKey(apiBase: string, clientId: string): string {
  return `everycode.hiddenConversations:${(apiBase || '').trim()}:${(clientId || '').trim()}`
}

/** 解析存下来的登记表；坏数据一律当空表，不让它把会话列表搞崩。 */
export function parseHiddenMap(raw: string | null): HiddenMap {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: HiddenMap = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^\d+$/.test(key)) continue
      if (!value || typeof value !== 'object') continue
      const entry = value as Partial<HiddenEntry>
      const parent = typeof entry.parent === 'number' ? entry.parent : 0
      const at = typeof entry.at === 'number' ? entry.at : 0
      out[key] = { parent, at }
    }
    return out
  } catch {
    return {}
  }
}

export function serializeHiddenMap(map: HiddenMap): string {
  return JSON.stringify(map)
}

/** 孤儿判定：父会话已不存在、或登记太久远（默认 7 天）。 */
export function staleHiddenIds(
  map: HiddenMap,
  aliveIds: Set<number>,
  now = Date.now(),
  maxAgeMs = 7 * 24 * 60 * 60 * 1000
): number[] {
  const stale: number[] = []
  for (const [key, entry] of Object.entries(map)) {
    const id = Number(key)
    if (!Number.isFinite(id)) continue
    if (!aliveIds.has(entry.parent) || entry.at <= 0 || now - entry.at > maxAgeMs) stale.push(id)
  }
  return stale
}

export interface HiddenRegistry {
  /** 这条会话是不是隐藏的子会话。 */
  isHidden(id: number | null | undefined): boolean
  /** 子会话的父会话 id；没登记时返回 0。 */
  parentOf(id: number): number
  /** 登记一条子会话。 */
  hide(subId: number, parentId: number): void
  /** 取消登记（子会话被删除时用）。 */
  unhide(subId: number): void
  /** 当前登记表快照。 */
  entries(): HiddenMap
  /** 清掉过期的脏数据，返回被清掉的 id。 */
  prune(aliveIds: Set<number>): number[]
  /** 换账号 / 退出登录时清空。 */
  clear(): void
}

export function createHiddenRegistry(key: string, storage: StorageLike): HiddenRegistry {
  let map: HiddenMap | null = null

  function load(): HiddenMap {
    if (map) return map
    try {
      map = parseHiddenMap(storage.getItem(key))
    } catch {
      map = {}
    }
    return map
  }

  function save(): void {
    try {
      storage.setItem(key, serializeHiddenMap(load()))
    } catch {
      // 存不下时只保留本次进程内的登记：界面当次仍然正常，重启后可能漏出来。
    }
  }

  return {
    isHidden(id) {
      if (!id) return false
      return Object.prototype.hasOwnProperty.call(load(), String(id))
    },
    parentOf(id) {
      return load()[String(id)]?.parent ?? 0
    },
    hide(subId, parentId) {
      if (!subId) return
      load()[String(subId)] = { parent: parentId, at: Date.now() }
      save()
    },
    unhide(subId) {
      if (!subId) return
      const current = load()
      if (!current[String(subId)]) return
      delete current[String(subId)]
      save()
    },
    entries() {
      return { ...load() }
    },
    prune(aliveIds) {
      const current = load()
      const stale = staleHiddenIds(current, aliveIds)
      if (!stale.length) return []
      for (const id of stale) delete current[String(id)]
      save()
      return stale
    },
    clear() {
      map = {}
      try {
        storage.removeItem(key)
      } catch {
        // 清不掉只是多一份过期登记，孤儿清理会兜住。
      }
    }
  }
}

let current: { key: string; registry: HiddenRegistry } | null = null

/** 当前登录态下的登记表；换账号后按新 key 重建。 */
export function hiddenRegistry(apiBase: string, clientId: string): HiddenRegistry {
  const key = hiddenKey(apiBase, clientId)
  if (current && current.key === key) return current.registry
  const storage: StorageLike =
    typeof localStorage !== 'undefined'
      ? localStorage
      : { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
  const registry = createHiddenRegistry(key, storage)
  current = { key, registry }
  return registry
}

/** 测试用：忘掉当前实例。 */
export function resetHiddenRegistryCache(): void {
  current = null
}
