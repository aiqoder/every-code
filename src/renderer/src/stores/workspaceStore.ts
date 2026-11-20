import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { getMe } from '@/api/auth'
import {
  createWorkspace,
  importWorkspaceDirectories,
  listWorkspaces,
  updateWorkspace,
  type Workspace,
  type WorkspaceInput
} from '@/api/workspaces'
import { useSessionStore } from './sessionStore'
import { DEFAULT_WORKSPACE_ICON } from '@/lib/workspaceIcon'

/**
 * 本机目录与工作空间的归属：
 * 工作空间在上，一个空间可以挂多个本机目录；目录只属于一个空间。
 * 归属只存本机，不上传服务端；服务端只保存空间本身和会话/任务的 workspaceId。
 */
export const useWorkspaceStore = defineStore('workspaces', () => {
  const session = useSessionStore()
  const items = ref<Workspace[]>([])
  const loading = ref(false)
  const error = ref('')
  const migrationWarning = ref('')
  let generation = 0
  let pending: Promise<void> | null = null
  let importing: Promise<void> | null = null
  let legacyLoaded = false
  let defaultDir = ''

  watch(
    () => [session.apiBase, session.apiKey],
    () => {
      generation += 1
      items.value = []
      error.value = ''
      migrationWarning.value = ''
      loading.value = false
      pending = null
      importing = null
      legacyLoaded = false
      defaultDir = ''
    },
    { flush: 'sync' }
  )

  function scopeKey(): string {
    return `${session.apiBase}:${session.user?.id || ''}:${session.clientId}`
  }

  /** 单目录时代的旧键，读取时迁移到目录列表后删除。 */
  function legacyKey(id: number): string {
    return `everycode.workspace-path:${scopeKey()}:${id}`
  }

  function dirsKey(id: number): string {
    return `everycode.workspace-dirs:${scopeKey()}:${id}`
  }

  function currentKey(id: number): string {
    return `everycode.workspace-current:${scopeKey()}:${id}`
  }

  async function systemDefault(): Promise<string> {
    if (defaultDir) return defaultDir
    defaultDir = window.api?.loop ? await window.api.loop.defaultWorkspace().catch(() => '') : ''
    return defaultDir
  }

  function normalize(paths: unknown): string[] {
    if (!Array.isArray(paths)) return []
    const seen = new Set<string>()
    const list: string[] = []
    for (const item of paths) {
      if (typeof item !== 'string') continue
      const path = item.trim()
      if (!path || seen.has(path)) continue
      seen.add(path)
      list.push(path)
    }
    return list
  }

  function readDirs(id: number): string[] {
    let saved: string[] = []
    try {
      saved = normalize(JSON.parse(localStorage.getItem(dirsKey(id)) || '[]'))
    } catch {
      // 存了坏数据时按没有目录处理，旧的单目录键仍可兜底。
    }
    const legacy = (localStorage.getItem(legacyKey(id)) || '').trim()
    if (legacy && !saved.includes(legacy)) saved = [...saved, legacy]
    return saved
  }

  function writeDirs(id: number, paths: string[]): void {
    const list = normalize(paths)
    try {
      localStorage.setItem(dirsKey(id), JSON.stringify(list))
      // 旧的单目录键已经并入列表，删掉避免两处状态打架。
      localStorage.removeItem(legacyKey(id))
    } catch {
      // localStorage 不可用时本次只在内存里生效；刷新后由默认目录兜底。
    }
  }

  /** 空间下的全部本机目录。 */
  function directories(id: number): string[] {
    return readDirs(id)
  }

  function addDirectory(id: number, path: string): string[] {
    const next = normalize([...readDirs(id), path])
    writeDirs(id, next)
    return next
  }

  function removeDirectory(id: number, path: string): string[] {
    const next = readDirs(id).filter((item) => item !== path.trim())
    writeDirs(id, next)
    if (currentDirectory(id) === path.trim()) setCurrentDirectory(id, next[0] || '')
    return next
  }

  /** 覆盖空间下的目录列表，用于编辑空间时批量保存。 */
  function setDirectories(id: number, paths: string[]): string[] {
    const next = normalize(paths)
    writeDirs(id, next)
    if (!next.includes(currentDirectory(id))) setCurrentDirectory(id, next[0] || '')
    return next
  }

  /** 空间当前选中的目录；没选过时取列表第一项。 */
  function currentDirectory(id: number): string {
    const saved = (localStorage.getItem(currentKey(id)) || '').trim()
    const dirs = readDirs(id)
    if (saved && dirs.includes(saved)) return saved
    return dirs[0] || ''
  }

  function setCurrentDirectory(id: number, path: string): void {
    try {
      if (path.trim()) localStorage.setItem(currentKey(id), path.trim())
      else localStorage.removeItem(currentKey(id))
    } catch {
      // 忽略存储失败：本次仍按传入路径使用。
    }
  }

  /** 由旧单目录配置（workspace-path）恢复出来的目录，迁移时可以并入目标空间。 */
  function legacyDirectories(): string[] {
    const found: string[] = []
    // 只读当前账号和客户端的旧键，避免把其他身份的目录登记到本次空间。
    const prefix = `everycode.workspace-path:${scopeKey()}:`
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index) || ''
        if (!key.startsWith(prefix)) continue
        const path = (localStorage.getItem(key) || '').trim()
        if (path && !found.includes(path)) found.push(path)
      }
    } catch {
      // localStorage 不可用时按没有旧绑定处理。
    }
    return found
  }

  /** 旧单目录键已经并进空间目录列表，迁移完成后清理残留，避免再被并到别的空间。 */
  function clearLegacyKeys(): void {
    const prefix = `everycode.workspace-path:${scopeKey()}:`
    try {
      const stale: string[] = []
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index) || ''
        if (key.startsWith(prefix)) stale.push(key)
      }
      for (const key of stale) localStorage.removeItem(key)
    } catch {
      // localStorage 不可用时忽略。
    }
  }

  async function load(): Promise<void> {
    if (!session.loggedIn) {
      items.value = []
      return
    }
    if (pending) return pending
    const current = generation
    loading.value = true
    error.value = ''
    const task = (async () => {
      try {
        if (!session.user) {
          const user = await getMe()
          if (current !== generation) return
          session.user = user
        }
        const result = await listWorkspaces()
        if (current !== generation) return
        items.value = result
      } catch (err) {
        if (current !== generation) return
        error.value = err instanceof Error ? err.message : '读取工作空间失败'
        throw err
      } finally {
        if (current === generation) {
          loading.value = false
          pending = null
        }
      }
    })()
    pending = task
    return task
  }

  async function create(input: WorkspaceInput, paths: string[] = []): Promise<Workspace> {
    const current = generation
    const saved = await createWorkspace(input)
    if (current !== generation) throw new Error('账号已变更，请重新操作')
    items.value = [...items.value, saved]
    if (paths.length) {
      writeDirs(saved.id, paths)
      setCurrentDirectory(saved.id, paths[0])
    }
    return saved
  }

  async function update(id: number, input: WorkspaceInput): Promise<Workspace> {
    const current = generation
    const saved = await updateWorkspace(id, input)
    if (current !== generation) throw new Error('账号已变更，请重新操作')
    items.value = items.value.map((item) => (item.id === id ? saved : item))
    return saved
  }

  /**
   * 旧版本没有工作空间，只有本机目录。升级后把目录归入同一个空间
   * （没有空间时先建一个默认空间），服务端按用户 + 客户端 + 目录保证幂等。
   */
  async function importLegacy(): Promise<void> {
    if (!session.loggedIn || !window.api?.loop || legacyLoaded) return
    if (importing) return importing
    const current = generation
    const task = (async () => {
      try {
        await importLegacyEntries(current)
        if (current === generation) legacyLoaded = true
      } catch (err) {
        if (current === generation)
          error.value = err instanceof Error ? err.message : '迁移旧工作空间失败'
        throw err
      } finally {
        if (current === generation) importing = null
      }
    })()
    importing = task
    return task
  }

  async function importLegacyEntries(current: number): Promise<void> {
    await load()
    if (current !== generation) return
    const entries = await window.api.loop.listWorkspaceEntries()
    const fallback = await systemDefault()
    if (current !== generation) return
    const paths = normalize([...entries.map((entry) => entry.path), ...legacyDirectories()])
    if (!paths.length) return
    // 空间已由用户创建时不再往任意空间里塞旧数据，交由用户在空间内导入。
    if (items.value.length > 0) return
    const target = await createWorkspace({
      name: '默认工作空间',
      description: '升级时自动建立，用于归置旧版本按目录保存的对话和任务',
      icon: DEFAULT_WORKSPACE_ICON
    })
    if (current !== generation) return
    items.value = [...items.value, target]
    writeDirs(
      target.id,
      paths.filter((path) => path !== fallback || entries.some((entry) => entry.path === fallback))
    )
    setCurrentDirectory(target.id, paths[0] || fallback)
    // 旧单目录键已经并进这次建立的空间目录列表，读一次就能清掉。
    clearLegacyKeys()
    const result = await importWorkspaceDirectories(target.id, session.clientId, paths)
    if (current !== generation) return
    await load()
    if (current === generation) {
      migrationWarning.value =
        result.unassigned > 0
          ? `仍有 ${result.unassigned} 条旧对话或任务未迁移，因无法确认所属客户端已保留原数据，请联系管理员确认归属。`
          : ''
    }
  }

  return {
    items,
    loading,
    error,
    migrationWarning,
    load,
    create,
    update,
    directories,
    addDirectory,
    removeDirectory,
    setDirectories,
    currentDirectory,
    setCurrentDirectory,
    systemDefault,
    importLegacy
  }
})
