import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useSessionStore } from './sessionStore'

/**
 * 顶部页签里的工作空间 tab。
 * 只存本机：记的是打开过的空间 id，名称和图标始终以服务端空间列表为准。
 * 归属按服务器 + 客户端隔离；账号切换后由页面按可见空间列表裁掉失效的 id。
 */
export const useWorkspaceTabsStore = defineStore('workspaceTabs', () => {
  const session = useSessionStore()
  const ids = ref<number[]>([])

  function storageKey(): string {
    return `everycode.workspace-tabs:${session.apiBase}:${session.clientId}`
  }

  function normalize(value: unknown): number[] {
    if (!Array.isArray(value)) return []
    const seen = new Set<number>()
    const list: number[] = []
    for (const item of value) {
      const id = Number(item)
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue
      seen.add(id)
      list.push(id)
    }
    return list
  }

  function read(): number[] {
    try {
      return normalize(JSON.parse(localStorage.getItem(storageKey()) || '[]'))
    } catch {
      // 存了坏数据时按没有打开的 tab 处理。
      return []
    }
  }

  function write(list: number[]): void {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(list))
    } catch {
      // localStorage 不可用时本次只在内存里生效。
    }
  }

  watch(
    () => [session.apiBase, session.clientId] as const,
    () => {
      ids.value = read()
    },
    { immediate: true, flush: 'sync' }
  )

  /** 打开一个空间 tab；已经打开时只保持原顺序，不重复追加。 */
  function open(id: number): void {
    if (!Number.isSafeInteger(id) || id <= 0 || ids.value.includes(id)) return
    ids.value = [...ids.value, id]
    write(ids.value)
  }

  function close(id: number): void {
    if (!ids.value.includes(id)) return
    ids.value = ids.value.filter((item) => item !== id)
    write(ids.value)
  }

  /** 按当前账号可见的空间列表裁掉失效的 tab（空间被删除或换了账号）。 */
  function prune(visible: number[]): void {
    const allowed = new Set(visible)
    const next = ids.value.filter((item) => allowed.has(item))
    if (next.length === ids.value.length) return
    ids.value = next
    write(next)
  }

  return { ids, open, close, prune }
})
