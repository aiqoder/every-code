import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { getMe } from '@/api/auth'
import {
  archiveWorkspace,
  createWorkspace,
  listWorkspaceDirectories,
  listWorkspaces,
  setWorkspaceDirectories,
  unarchiveWorkspace,
  updateWorkspace,
  type Workspace,
  type WorkspaceInput
} from '@/api/workspaces'
import { useSessionStore } from './sessionStore'

/**
 * 本机目录与分组（= 服务端的 workspace）的归属：
 * 分组只是目录容器，一个分组可以挂多个本机目录；目录只属于一个分组，也可以不属于任何分组（未分组）。
 * 归属关系保存在服务端（workspace_directories，按用户 + 客户端隔离），
 * localStorage 只作离线缓存：登录加载时以服务端为准覆盖本地，
 * 本地未同步的旧数据/离线改动在加载时一次性上传；目录变更时双写。
 * 「未分组」目录只存本机，其会话/任务归到服务的未分配（workspaceId = 0）。
 * 会话/任务的归属仍由服务端 workspaceId + 本机路径表达。
 */
export const useWorkspaceStore = defineStore('workspaces', () => {
  const session = useSessionStore()
  const items = ref<Workspace[]>([])
  /**
   * 目录列表存在 localStorage 里，不是 ref。每次写入递增这个版本号，
   * 让读目录的 computed（侧栏分组、未分组列表）能跟着重算。
   */
  const dirsVersion = ref(0)
  /** 已归档的空间。只在用户主动展开「已归档」时加载，平时不占列表。 */
  const archivedItems = ref<Workspace[]>([])
  const archivedLoading = ref(false)
  const loading = ref(false)
  /**
   * 是否已经成功加载过一次分组：页面按分组作用域重挂载时，store 还在，
   * 侧栏可以直接用现有列表，不必再显示「正在读取项目」。
   */
  const bootedOnce = ref(false)
  const error = ref('')
  const migrationWarning = ref('')
  let generation = 0
  let pending: Promise<void> | null = null
  let importing: Promise<void> | null = null
  let legacyLoaded = false
  let defaultDir = ''
  /** 待上传的目录列表（key 为空间 ID，值为最新期望状态），失败时下次加载重试。 */
  const dirSyncPending = new Map<number, string[]>()
  let dirSyncRunning = false

  watch(
    () => [session.apiBase, session.apiKey],
    () => {
      generation += 1
      items.value = []
      archivedItems.value = []
      archivedLoading.value = false
      error.value = ''
      migrationWarning.value = ''
      loading.value = false
      bootedOnce.value = false
      pending = null
      importing = null
      legacyLoaded = false
      defaultDir = ''
      dirSyncPending.clear()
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

  /** 目录列表是否已成功同步到服务端。缺省表示本地有未上传的状态。 */
  function syncedKey(id: number): string {
    return `everycode.workspace-dirs-synced:${scopeKey()}:${id}`
  }

  function isSynced(id: number): boolean {
    try {
      return localStorage.getItem(syncedKey(id)) === '1'
    } catch {
      return false
    }
  }

  function markSynced(id: number, synced: boolean): void {
    try {
      if (synced) localStorage.setItem(syncedKey(id), '1')
      else localStorage.removeItem(syncedKey(id))
    } catch {
      // 存储失败只影响下次加载的同步判断，按未同步处理是安全侧。
    }
  }

  /** 本机是否记录过该空间的目录列表（区别于「同步后为空」）。 */
  function hasLocalDirs(id: number): boolean {
    try {
      return localStorage.getItem(dirsKey(id)) !== null || !!localStorage.getItem(legacyKey(id))
    } catch {
      return false
    }
  }

  /** 目录路径 → Git 远端地址。只存本机，和目录绑定一样不上传服务端。 */
  function gitKey(id: number): string {
    return `everycode.workspace-git:${scopeKey()}:${id}`
  }

  /**
   * 「未分组」目录：不属于任何分组的本机目录。
   * 只存本机（不传服务端）；会话/任务归到服务的未分配（workspaceId = 0）。
   */
  function ungroupedKey(): string {
    return `everycode.ungrouped-dirs:${scopeKey()}`
  }

  function readUngrouped(): string[] {
    void dirsVersion.value
    try {
      return normalize(JSON.parse(localStorage.getItem(ungroupedKey()) || '[]'))
    } catch {
      // 存了坏数据时按没有未分组目录处理。
      return []
    }
  }

  function writeUngrouped(paths: string[]): string[] {
    const list = normalize(paths)
    try {
      if (list.length) localStorage.setItem(ungroupedKey(), JSON.stringify(list))
      else localStorage.removeItem(ungroupedKey())
    } catch {
      // localStorage 不可用时本次只在内存里生效。
    }
    dirsVersion.value += 1
    return list
  }

  /** 未分组作用域下当前选中的目录。 */
  function ungroupedCurrentKey(): string {
    return `everycode.ungrouped-current:${scopeKey()}`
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
    void dirsVersion.value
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

  /** 只写本地缓存，不动同步标记；服务端拉取覆盖和本地变更共用。 */
  function cacheDirs(id: number, paths: string[]): string[] {
    const list = normalize(paths)
    try {
      localStorage.setItem(dirsKey(id), JSON.stringify(list))
      // 旧的单目录键已经并入列表，删掉避免两处状态打架。
      localStorage.removeItem(legacyKey(id))
    } catch {
      // localStorage 不可用时本次只在内存里生效。
    }
    dirsVersion.value += 1
    return list
  }

  /** 本地变更：写缓存、标记未同步并排队上传服务端。 */
  function writeDirs(id: number, paths: string[]): void {
    const list = cacheDirs(id, paths)
    markSynced(id, false)
    scheduleDirSync(id, list)
  }

  /** 排队上传目录列表；同一空间只保留最新期望状态，串行提交。 */
  function scheduleDirSync(id: number, paths: string[]): void {
    if (!id || !session.loggedIn) return
    dirSyncPending.set(id, normalize(paths))
    void flushDirSync()
  }

  async function flushDirSync(): Promise<void> {
    if (dirSyncRunning) return
    dirSyncRunning = true
    const current = generation
    try {
      while (dirSyncPending.size > 0) {
        const next = dirSyncPending.entries().next().value as [number, string[]]
        const [id, paths] = next
        dirSyncPending.delete(id)
        if (current !== generation) return
        try {
          await setWorkspaceDirectories(id, session.clientId, paths)
          // 上传期间又有新变更时不能标记已同步，留待下一轮。
          if (!dirSyncPending.has(id)) markSynced(id, true)
        } catch {
          // 离线/服务失败：本地缓存仍是最新，保持未同步标记，下次加载或变更时重试。
        }
      }
    } finally {
      dirSyncRunning = false
    }
  }

  /**
   * 登录加载时同步目录归属：
   * - 本地没有记录或已同步过 → 以服务端为准覆盖本地缓存（含被别的设备清空的情况）；
   * - 本地有未同步的记录（旧版本数据/离线改动）→ 一次性上传，服务端为准之前先保住本地状态。
   * 失败不阻塞空间列表加载，离线时继续用本地缓存。
   */
  async function syncDirectories(workspaces: Workspace[], current: number): Promise<void> {
    let bindings
    try {
      bindings = await listWorkspaceDirectories(session.clientId)
    } catch {
      return
    }
    if (current !== generation) return
    const grouped = new Map<number, string[]>()
    for (const binding of bindings) {
      const list = grouped.get(binding.workspaceId) || []
      list.push(binding.path)
      grouped.set(binding.workspaceId, list)
    }
    // 归档空间的绑定也一并缓存，恢复归档时目录原样可用。
    const ids = new Set<number>([...workspaces.map((item) => item.id), ...grouped.keys()])
    for (const id of ids) {
      if (current !== generation) return
      const serverPaths = grouped.get(id) || []
      if (!hasLocalDirs(id) || isSynced(id)) {
        cacheDirs(id, serverPaths)
        markSynced(id, true)
        continue
      }
      try {
        await setWorkspaceDirectories(id, session.clientId, readDirs(id))
        if (current !== generation) return
        markSynced(id, true)
      } catch {
        // 上传失败保持未同步，下次加载重试。
      }
    }
  }

  /**
   * 目录的 Git 远端地址表（key 为目录路径）。
   * 探测结果只在本机保留，服务端不存这份数据。
   */
  function readGit(id: number): Record<string, string> {
    try {
      const raw = localStorage.getItem(gitKey(id))
      if (!raw) return {}
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const out: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof key !== 'string' || typeof value !== 'string') continue
        const path = key.trim()
        const remote = value.trim()
        if (path && remote) out[path] = remote
      }
      return out
    } catch {
      return {}
    }
  }

  function writeGit(id: number, map: Record<string, string>): void {
    try {
      const keys = Object.keys(map)
      if (!keys.length) localStorage.removeItem(gitKey(id))
      else localStorage.setItem(gitKey(id), JSON.stringify(map))
    } catch {
      // localStorage 不可用时只影响本次展示，下次进入会重新探测。
    }
  }

  /** 当前空间下所有已记录的 Git 地址。 */
  function gitUrls(id: number): Record<string, string> {
    return readGit(id)
  }

  function gitUrl(id: number, path: string): string {
    return readGit(id)[path.trim()] || ''
  }

  /** 新增目录后探测 Git 远端并写入目录表；没有 git / 不是仓库时不写。 */
  async function rememberGit(id: number, paths: string[]): Promise<Record<string, string>> {
    const list = normalize(paths)
    const bridge = window.api?.loop
    if (!id || !list.length || !bridge?.gitRemote) return readGit(id)
    const map = readGit(id)
    let changed = false
    for (const path of list) {
      if (!path || map[path]) continue
      const remote = await bridge.gitRemote(path).catch(() => '')
      if (!remote) continue
      map[path] = remote
      changed = true
    }
    if (changed) writeGit(id, map)
    return map
  }

  /** 移除登记时顺手清掉对应的 Git 地址。 */
  function forgetGit(id: number, paths: string[]): void {
    const map = readGit(id)
    let changed = false
    for (const path of normalize(paths)) {
      if (!map[path]) continue
      delete map[path]
      changed = true
    }
    if (changed) writeGit(id, map)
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
    const target = path.trim()
    // 必须先判断「是不是当前目录」再删：删完再读会回落到 next[0]，永远比不出结果，
    // 留下一个指向已删目录的 current，重启后又被恢复回来。
    const wasCurrent = currentDirectory(id) === target
    const next = readDirs(id).filter((item) => item !== target)
    writeDirs(id, next)
    forgetGit(id, [target])
    if (wasCurrent) setCurrentDirectory(id, next[0] || '')
    return next
  }

  /** 覆盖空间下的目录列表，用于编辑空间时批量保存。 */
  function setDirectories(id: number, paths: string[]): string[] {
    const next = normalize(paths)
    const removed = readDirs(id).filter((path) => !next.includes(path))
    writeDirs(id, next)
    if (removed.length) forgetGit(id, removed)
    if (!next.includes(currentDirectory(id))) setCurrentDirectory(id, next[0] || '')
    return next
  }

  /** 未分组目录列表（不属于任何分组）。 */
  function ungroupedDirectories(): string[] {
    return readUngrouped()
  }

  function addUngrouped(path: string): string[] {
    return writeUngrouped([...readUngrouped(), path])
  }

  function removeUngrouped(path: string): string[] {
    const target = path.trim()
    // 同上：先记下当前目录，删完再比会读到回落值，导致 current 残留、重启后目录复活。
    const wasCurrent = ungroupedCurrentDirectory() === target
    const next = writeUngrouped(readUngrouped().filter((item) => item !== target))
    if (wasCurrent) setUngroupedCurrentDirectory(next[0] || '')
    return next
  }

  /** 未分组作用域当前目录；没选过/已失效时取第一个未分组目录。 */
  function ungroupedCurrentDirectory(): string {
    const saved = (localStorage.getItem(ungroupedCurrentKey()) || '').trim()
    const dirs = readUngrouped()
    if (saved && dirs.includes(saved)) return saved
    return dirs[0] || ''
  }

  function setUngroupedCurrentDirectory(path: string): void {
    try {
      if (path.trim()) localStorage.setItem(ungroupedCurrentKey(), path.trim())
      else localStorage.removeItem(ungroupedCurrentKey())
    } catch {
      // 忽略存储失败：本次仍按传入路径使用。
    }
  }

  /**
   * 把目录移到某个分组（toGroupId 非空）或移到未分组（toGroupId 为空）。
   * 源分组/未分组里的旧登记一并清掉；两次目录覆盖都走 scheduleDirSync 串行排队，
   * 服务端按空间整体覆盖，幂等。
   */
  function moveDirectory(path: string, fromGroupId: number | null, toGroupId: number | null): void {
    const target = path.trim()
    if (!target) return
    if (toGroupId) {
      addDirectory(toGroupId, target)
      if (fromGroupId && fromGroupId !== toGroupId) removeDirectory(fromGroupId, target)
      removeUngrouped(target)
      void rememberGit(toGroupId, [target])
      return
    }
    if (fromGroupId) removeDirectory(fromGroupId, target)
    addUngrouped(target)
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
        const result = await listWorkspaces(session.clientId)
        if (current !== generation) return
        items.value = result
        // 目录归属以服务端为准；失败时静默降级为本地缓存，不阻塞空间列表。
        await syncDirectories(result, current)
        bootedOnce.value = true
      } catch (err) {
        if (current !== generation) return
        error.value = err instanceof Error ? err.message : '读取分组失败'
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
    const saved = await createWorkspace(input, session.clientId)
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
    const saved = await updateWorkspace(id, input, session.clientId)
    if (current !== generation) throw new Error('账号已变更，请重新操作')
    items.value = items.value.map((item) => (item.id === id ? saved : item))
    return saved
  }

  /**
   * 拉取已归档空间。归档不是删除：服务和会话/任务归属都还在，
   * 只有用户展开「已归档」时才请求，平时不进主列表。
   */
  async function loadArchived(): Promise<void> {
    if (!session.loggedIn) {
      archivedItems.value = []
      return
    }
    const current = generation
    archivedLoading.value = true
    try {
      const result = await listWorkspaces(session.clientId, 'archived')
      if (current !== generation) return
      archivedItems.value = result
    } catch (err) {
      // 归档列表是次要信息，失败不污染主列表的错误提示，由调用方决定怎么提示。
      if (current !== generation) return
      throw err
    } finally {
      if (current === generation) archivedLoading.value = false
    }
  }

  /** 归档空间。从主列表移入已归档列表，本机目录绑定保持不动。 */
  async function archive(id: number): Promise<Workspace> {
    const current = generation
    const saved = await archiveWorkspace(id, session.clientId)
    if (current !== generation) throw new Error('账号已变更，请重新操作')
    items.value = items.value.filter((item) => item.id !== id)
    archivedItems.value = [...archivedItems.value.filter((item) => item.id !== id), saved]
    return saved
  }

  /** 恢复归档空间。回到主列表，目录绑定原样可用。 */
  async function unarchive(id: number): Promise<Workspace> {
    const current = generation
    const saved = await unarchiveWorkspace(id, session.clientId)
    if (current !== generation) throw new Error('账号已变更，请重新操作')
    archivedItems.value = archivedItems.value.filter((item) => item.id !== id)
    items.value = [...items.value.filter((item) => item.id !== id), saved].sort(
      (a, b) => a.id - b.id
    )
    return saved
  }

  /**
   * 旧版本没有分组，只有本机目录。升级后把旧目录登记为「未分组」，
   * 不再自动创建默认分组（系统内不保留任何默认分组）；
   * 旧版本按目录保存的对话/任务归属本就是未分配（workspaceId = 0）。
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
          error.value = err instanceof Error ? err.message : '迁移旧目录失败'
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
    if (current !== generation) return
    const paths = normalize([...entries.map((entry) => entry.path), ...legacyDirectories()])
    if (!paths.length) return
    // 已经挂在某个分组下的目录不重复登记为未分组。
    const grouped = new Set<string>()
    for (const item of items.value) {
      for (const path of readDirs(item.id)) grouped.add(path)
    }
    const ungrouped = readUngrouped()
    const toAdd = paths.filter((path) => !grouped.has(path) && !ungrouped.includes(path))
    if (toAdd.length) writeUngrouped([...ungrouped, ...toAdd])
    // 旧单目录键已经并入未分组列表，读一次就能清掉。
    clearLegacyKeys()
  }

  return {
    items,
    archivedItems,
    archivedLoading,
    loading,
    error,
    migrationWarning,
    load,
    loadArchived,
    create,
    update,
    archive,
    unarchive,
    directories,
    addDirectory,
    removeDirectory,
    setDirectories,
    ungroupedDirectories,
    addUngrouped,
    removeUngrouped,
    ungroupedCurrentDirectory,
    setUngroupedCurrentDirectory,
    moveDirectory,
    gitUrls,
    gitUrl,
    rememberGit,
    currentDirectory,
    setCurrentDirectory,
    systemDefault,
    importLegacy,
    bootedOnce
  }
})
