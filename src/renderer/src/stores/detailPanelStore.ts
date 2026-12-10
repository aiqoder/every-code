import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type { BrowserTabInfo } from '@shared/browser'
import type { TerminalSessionInfo } from '@shared/terminal'
import { useSessionStore } from './sessionStore'

/**
 * 右侧详情面板的标签状态。
 *
 * 标签按「工作目录 cwd」分桶，和编辑器、终端的作用域保持一致：切目录就切一整套
 * 标签。浏览器标签会持久化（只存 URL，重启后按 URL 重新建）；终端标签只持久化
 * 会话 id、标题和只读标记，用来保持标签顺序——pty 本身随进程生死，对账时只保留
 * 还活着的会话。
 *
 * 主进程才是浏览器 / 终端的真正所有者，这里只做视图层对账，避免两处状态打架。
 */

export type DetailTabKind = 'browser' | 'terminal'

export interface DetailTab {
  /** 全局唯一：browser:<browserTabId> / terminal:<sessionId> */
  id: string
  kind: DetailTabKind
  label: string
  /** browser：主进程标签 id */
  browserTabId?: string
  /** browser：当前地址（持久化用，重启后按它重建） */
  url?: string
  faviconUrl?: string
  /** terminal：主进程会话 id */
  terminalSessionId?: string
  /** terminal：只读（AI 后台任务镜像） */
  readonly?: boolean
}

interface Bucket {
  tabs: DetailTab[]
  activeId: string
}

/** 停靠面板宽度可拖动，限制在这个区间内；不按目录记，整个应用一份。 */
export const MIN_DETAIL_WIDTH = 350
export const MAX_DETAIL_WIDTH = 450
const DEFAULT_DETAIL_WIDTH = 350
const WIDTH_STORAGE_KEY = 'everycode.detailWidth'

function clampWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_DETAIL_WIDTH
  return Math.min(MAX_DETAIL_WIDTH, Math.max(MIN_DETAIL_WIDTH, Math.round(value)))
}

function loadWidth(): number {
  try {
    const raw = localStorage.getItem(WIDTH_STORAGE_KEY)
    return raw ? clampWidth(Number(raw)) : DEFAULT_DETAIL_WIDTH
  } catch {
    return DEFAULT_DETAIL_WIDTH
  }
}

function browserTabId(browserId: string): string {
  return `browser:${browserId}`
}

function terminalTabId(sessionId: string): string {
  return `terminal:${sessionId}`
}

/**
 * 标签 id 会因为主进程重建而变化，按稳定身份把激活态找回来：
 * 先认 id，再认浏览器标签 id，最后按 URL / 终端会话 id，文件夹固定单例。
 * 同 URL 的多个标签只能靠 id 区分，所以 id 这一层必须在 URL 前面。
 */
function restoreActiveId(next: DetailTab[], previous: DetailTab | undefined): string {
  if (!previous) return next[0]?.id ?? ''
  const sameId = next.find((tab) => tab.id === previous.id)
  if (sameId) return sameId.id
  if (previous.kind === 'browser') {
    return (
      next.find(
        (tab) =>
          tab.kind === 'browser' && !!tab.browserTabId && tab.browserTabId === previous.browserTabId
      )?.id ??
      next.find((tab) => tab.kind === 'browser' && tab.url === previous.url)?.id ??
      next.find((tab) => tab.kind === 'browser')?.id ??
      next[0]?.id ??
      ''
    )
  }
  if (previous.kind === 'terminal') {
    return (
      next.find(
        (tab) => tab.kind === 'terminal' && tab.terminalSessionId === previous.terminalSessionId
      )?.id ??
      next.find((tab) => tab.kind === 'browser')?.id ??
      next.find((tab) => tab.kind === 'terminal')?.id ??
      next[0]?.id ??
      ''
    )
  }
  return next[0]?.id ?? ''
}

export const useDetailPanelStore = defineStore('detailPanel', () => {
  const session = useSessionStore()

  /**
   * 面板开合：默认收起，会话内记住用户的选择，但不持久化，重启回到「收起」。
   *
   * 收起只隐藏界面、不卸载组件——浏览器 / 终端标签由 AI 工具在主进程侧创建，
   * 收起时仍要接住 onTabCreated / onOpenInPanel 等事件，必要时自动展开。
   */
  const open = ref(false)
  function setOpen(next: boolean): void {
    if (open.value === next) return
    open.value = next
  }
  function toggleOpen(): void {
    open.value = !open.value
  }

  /**
   * 宽度可以拖动（350–450）。真正让出主内容宽度的前提是展开且落到工作目录；
   * 面板被提到独立窗口时也不占位。
   */
  const width = ref(loadWidth())
  /** 拖拽调整宽度：夹在 [MIN_DETAIL_WIDTH, MAX_DETAIL_WIDTH]，顺手记到本机。 */
  function setWidth(next: number): void {
    const value = clampWidth(next)
    if (value === width.value) return
    width.value = value
    try {
      localStorage.setItem(WIDTH_STORAGE_KEY, String(value))
    } catch {
      // 存不下只是下次回到默认宽度，不影响本次使用
    }
  }
  /** 面板被提到独立窗口：主窗口不再预留右侧宽度。不持久化，重启回到停靠态。 */
  const poppedOut = ref(false)

  const buckets = ref<Record<string, Bucket>>({})
  /** 当前桶的目录键；由 DetailPanel 在挂载/切目录时设置。 */
  const cwd = ref('')
  /**
   * cwd 还没落定时攒下来的 SSH 页签：从 SSH 维护页跳回对话页时，
   * 工作目录要等会话/空间接口回来才落定，页签先攒着，落定后补开。
   */
  const pendingSshTabs = ref<DetailTab[]>([])

  // 独立窗口是另一个 renderer，启动时还没拉 /me，拿不到 user.id；
  // 用 apiBase + 本机 clientId 做键，两个窗口才能读到同一份标签。
  function scopeKey(): string {
    return `${session.apiBase}:${session.clientId}`
  }

  function storageKey(dir: string): string {
    return `everycode.detailTabs:${scopeKey()}:${dir}`
  }

  /** 从 localStorage 恢复某个目录的标签（浏览器、文件夹和终端占位）。 */
  function loadBucket(dir: string): Bucket {
    if (!dir) return { tabs: [], activeId: '' }
    try {
      const raw = localStorage.getItem(storageKey(dir))
      if (!raw) return { tabs: [], activeId: '' }
      const parsed = JSON.parse(raw) as Bucket
      const tabs = Array.isArray(parsed.tabs)
        ? parsed.tabs.filter(
            (tab): tab is DetailTab =>
              !!tab &&
              typeof tab.id === 'string' &&
              (tab.kind === 'browser' ||
                (tab.kind === 'terminal' && typeof tab.terminalSessionId === 'string'))
          )
        : []
      const activeId = tabs.some((tab) => tab.id === parsed.activeId) ? parsed.activeId : ''
      return { tabs, activeId }
    } catch {
      return { tabs: [], activeId: '' }
    }
  }

  function saveBucket(dir: string): void {
    if (!dir) return
    const bucket = buckets.value[dir]
    if (!bucket) return
    // 终端只存会话 id、标题和只读标记，保持标签顺序；pty 归主进程管，
    // 已经退出的占位会在 reconcile 里被清掉。
    localStorage.setItem(storageKey(dir), JSON.stringify(bucket))
  }

  /**
   * 停靠态是否真的占位：用户展开面板、且已经落到工作目录，才预留右侧宽度。
   * 默认收起、开局 / 空会话时都不占位，免得主内容右边空一条。
   */
  const dockedVisible = computed(() => open.value && !!cwd.value)

  const bucket = computed<Bucket>(() => buckets.value[cwd.value] ?? { tabs: [], activeId: '' })
  const tabs = computed(() => bucket.value.tabs)
  const activeId = computed(() => bucket.value.activeId)
  const activeTab = computed(() => tabs.value.find((tab) => tab.id === activeId.value) || null)

  function ensureBucket(dir: string): Bucket {
    const existing = buckets.value[dir]
    if (existing) return existing
    const created = loadBucket(dir)
    buckets.value = { ...buckets.value, [dir]: created }
    return created
  }

  function setCwd(dir: string): void {
    cwd.value = dir
    if (dir) ensureBucket(dir)
  }

  // cwd 一落定就把攒着的 SSH 页签开进当前目录的桶
  watch(cwd, (dir) => {
    if (!dir || pendingSshTabs.value.length === 0) return
    const rest = pendingSshTabs.value
    pendingSshTabs.value = []
    for (const tab of rest) openTab(tab)
  })

  /** 独立窗口关掉后，主窗口要把共享的 localStorage 标签重新读回来（两边各有一份 Pinia）。 */
  function reloadBucket(dir: string): void {
    if (!dir) return
    buckets.value = { ...buckets.value, [dir]: loadBucket(dir) }
  }

  /** 更新某个目录的桶（不改引用，就换整个对象触发响应）。 */
  function patchBucket(dir: string, mutate: (next: Bucket) => void): void {
    const current = ensureBucket(dir)
    const next: Bucket = { tabs: [...current.tabs], activeId: current.activeId }
    mutate(next)
    buckets.value = { ...buckets.value, [dir]: next }
    saveBucket(dir)
  }

  function setActive(id: string): void {
    const dir = cwd.value
    if (!dir) return
    patchBucket(dir, (next) => {
      next.activeId = id
    })
  }

  /** 打开/激活一个标签：同 id 已存在就只切过去。 */
  function openTab(tab: DetailTab): void {
    const dir = cwd.value
    if (!dir) return
    patchBucket(dir, (next) => {
      const index = next.tabs.findIndex((item) => item.id === tab.id)
      if (index >= 0) {
        next.tabs[index] = { ...next.tabs[index], ...tab }
      } else {
        next.tabs.push(tab)
      }
      next.activeId = tab.id
    })
  }

  /** 仅更新标签的展示字段（标题、地址、favicon），不改变激活态。 */
  function updateTab(id: string, patch: Partial<DetailTab>): void {
    const dir = cwd.value
    if (!dir) return
    patchBucket(dir, (next) => {
      next.tabs = next.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab))
    })
  }

  function removeTab(id: string): void {
    const dir = cwd.value
    if (!dir) return
    patchBucket(dir, (next) => {
      const index = next.tabs.findIndex((item) => item.id === id)
      if (index < 0) return
      next.tabs.splice(index, 1)
      if (next.activeId === id) {
        const fallback = next.tabs[Math.min(index, next.tabs.length - 1)]
        next.activeId = fallback?.id ?? ''
      }
    })
  }

  function reorderTabs(ids: string[]): void {
    const dir = cwd.value
    if (!dir) return
    patchBucket(dir, (next) => {
      const map = new Map(next.tabs.map((tab) => [tab.id, tab]))
      const ordered = ids.map((id) => map.get(id)).filter((tab): tab is DetailTab => !!tab)
      if (ordered.length === next.tabs.length) next.tabs = ordered
    })
  }

  /**
   * 与主进程对账：终端按活着的会话重建，浏览器按主进程列表补齐/清理，
   * 持久化里记录但主进程已没有的浏览器标签用上次的 URL 重新创建。
   */
  async function reconcile(dir: string): Promise<void> {
    if (!dir) return
    const target = ensureBucket(dir)
    const api = window.api
    if (!api) return
    /** 对账开始时的标签集合：之后新增的才算“用户新开”，需要并回来。 */
    const beforeIds = new Set(target.tabs.map((tab) => tab.id))

    const [terminals, browsers] = await Promise.all([
      api.terminal?.list().catch(() => []) ?? Promise.resolve([]),
      api.browser?.list().catch(() => []) ?? Promise.resolve([])
    ])

    const scope = dir

    // 终端：本目录活着的会话（含 AI 只读镜像）是标签全集；
    // SSH 会话的 cwd 是 user@host 不等于桶目录，按会话 id 单独认领。
    const sessionList: TerminalSessionInfo[] = terminals ?? []
    const sessionById = new Map(sessionList.map((info) => [info.id, info]))
    const mine = sessionList
      .filter((info) => info.cwd === dir)
      .sort((a, b) => a.createdAt - b.createdAt)
    // 已记录在页签里的 SSH 会话也算「活着」，否则对账会把它们清掉
    const sshClaimed = new Set(
      sessionList.filter((info) => info.origin === 'ssh').map((info) => terminalTabId(info.id))
    )
    const liveTerminalIds = new Set([...mine.map((info) => terminalTabId(info.id)), ...sshClaimed])

    // 浏览器：主进程按窗口持有标签，只留当前目录的
    const liveBrowser = new Map(
      (browsers ?? [])
        .filter((info) => info.scope === scope)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((info) => [browserTabId(info.id), info])
    )

    // 持久化里记录、但主进程已没有的浏览器标签：按上次的 URL 重建。
    // 应用刚启动时窗口可能还没就绪，create 会失败；重试几次，仍失败就先不落盘，
    // 保留 localStorage 里的 URL，等下一次挂载/对账再恢复。
    const restored = new Map<string, BrowserTabInfo>()
    // 老标签 id -> 重建后的标签：浏览器重建后 id 会变，靠它把新 id 放回原来的位置
    const restoredByOldId = new Map<string, BrowserTabInfo>()
    let restoreFailed = false
    for (const tab of target.tabs) {
      if (tab.kind !== 'browser' || !tab.browserTabId) continue
      if (liveBrowser.has(tab.id)) continue
      const url = tab.url
      if (!url) continue
      let info = await api.browser?.create({ url, scope }).catch(() => null)
      for (let attempt = 0; !info && attempt < 2; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        info = await api.browser?.create({ url, scope }).catch(() => null)
      }
      if (info) {
        restored.set(browserTabId(info.id), info)
        restoredByOldId.set(tab.id, info)
      } else restoreFailed = true
    }

    const allBrowser = new Map<string, BrowserTabInfo>([...liveBrowser, ...restored])

    const seen = new Set<string>()
    const nextTabs: DetailTab[] = []
    for (const tab of target.tabs) {
      if (tab.kind === 'terminal') {
        const id = tab.terminalSessionId ? terminalTabId(tab.terminalSessionId) : tab.id
        if (!liveTerminalIds.has(id) || seen.has(id)) continue
        const info = sessionById.get(tab.terminalSessionId ?? '')
        if (!info) continue
        nextTabs.push(toTerminalTab(info))
        seen.add(id)
        continue
      }
      if (tab.kind === 'browser') {
        const info =
          (tab.browserTabId ? allBrowser.get(browserTabId(tab.browserTabId)) : null) ??
          restoredByOldId.get(tab.id) ??
          null
        if (!info) continue
        const id = browserTabId(info.id)
        if (seen.has(id)) continue
        nextTabs.push(toBrowserTab(info))
        seen.add(id)
        continue
      }
      // 其它（含旧版本存下的 fileTree）一律不迁移：编辑器只在主区域页签里
    }

    // 主进程里有、但本桶还没记录的浏览器标签（比如别处开的），补进来
    for (const [id, info] of allBrowser) {
      if (seen.has(id)) continue
      nextTabs.push(toBrowserTab(info))
      seen.add(id)
    }
    // 活着的终端会话也补齐
    for (const info of mine) {
      const id = terminalTabId(info.id)
      if (seen.has(id)) continue
      nextTabs.push(toTerminalTab(info))
      seen.add(id)
    }

    // reconcile 是异步的：await 期间用户可能已经新建了标签。只把「新出现的」并回来，
    // 不能在启动时已存在、但已被主进程关掉的标签上复活它；也不能覆盖新的激活态。
    const present = new Set(nextTabs.map((tab) => tab.id))
    const current = buckets.value[dir] ?? target
    for (const tab of current.tabs) {
      if (beforeIds.has(tab.id) || present.has(tab.id)) continue
      nextTabs.push(tab)
      present.add(tab.id)
    }

    const activeStill = nextTabs.some((tab) => tab.id === current.activeId)
    // 浏览器标签 id 会因主进程重建而变化：按 URL / 终端会话 id 把激活态找回来，
    // 不要掉回第一个标签，也不要掉回文件树（独立窗口里的 AI 靠当前浏览器标签定位）。
    const previousActive = current.tabs.find((tab) => tab.id === current.activeId)
    const activeId = activeStill ? current.activeId : restoreActiveId(nextTabs, previousActive)
    buckets.value = { ...buckets.value, [dir]: { tabs: nextTabs, activeId } }
    if (!restoreFailed) saveBucket(dir)
  }

  function toTerminalTab(info: {
    id: string
    title: string
    origin?: 'user' | 'ai' | 'ssh'
    readonly?: boolean
  }): DetailTab {
    return {
      id: terminalTabId(info.id),
      kind: 'terminal',
      label: info.title,
      terminalSessionId: info.id,
      readonly: info.readonly ?? info.origin === 'ai'
    }
  }

  function toBrowserTab(info: BrowserTabInfo): DetailTab {
    return {
      id: browserTabId(info.id),
      kind: 'browser',
      label: info.title || info.url,
      browserTabId: info.id,
      url: info.url,
      faviconUrl: info.faviconUrl
    }
  }

  /** 关闭标签：浏览器/终端还要销毁主进程资源。 */
  async function closeTab(id: string): Promise<void> {
    const tab = tabs.value.find((item) => item.id === id)
    if (!tab) return
    removeTab(id)
    const api = window.api
    if (tab.kind === 'browser' && tab.browserTabId) {
      await api?.browser?.close(tab.browserTabId).catch(() => undefined)
    } else if (tab.kind === 'terminal' && tab.terminalSessionId && !tab.readonly) {
      await api?.terminal?.kill(tab.terminalSessionId).catch(() => undefined)
    }
  }

  /** 新建浏览器标签：主进程建 view，回来落成桶里的标签并激活。 */
  async function openBrowserTab(url?: string): Promise<DetailTab | null> {
    const api = window.api?.browser
    if (!api || !cwd.value) return null
    const info = await api.create({ url, scope: cwd.value }).catch(() => null)
    if (!info) return null
    const tab = toBrowserTab(info)
    openTab(tab)
    return tab
  }

  /**
   * AI 已经在主进程建好了标签：直接收进当前目录的桶并激活。
   *
   * 工具走的是主进程通道，渲染层没参与建标签，所以不能按「新建」再建一次，
   * 只能把这枚已存在的标签登记进来——否则会出现第二个重复标签。
   * （窗口搬家用的是 browser:changed，不再走这里，所以这里可以放心激活。）
   */
  function adoptBrowserTab(info: BrowserTabInfo): DetailTab | null {
    // 独立窗口刚起来时 cwd 可能还没设过，用标签自带的作用域兜底，别把标签丢掉。
    if (!cwd.value && info.scope) setCwd(info.scope)
    if (!cwd.value) return null
    const tab = toBrowserTab(info)
    openTab(tab)
    // AI 在后台建了标签：面板若是收起状态，替用户展开，否则标签凭空消失。
    setOpen(true)
    return tab
  }

  /** 挂到已有的 pty 会话（后台小坞点进来时用），不新建进程。 */
  function openTerminalSession(sessionId: string, title = '终端', readonly = false): DetailTab {
    // 显式打开某个会话（含 AI 后台会话镜像）：面板收起时展开，否则用户看不到。
    setOpen(true)
    const id = terminalTabId(sessionId)
    const existing = tabs.value.find((tab) => tab.id === id)
    if (existing) {
      setActive(existing.id)
      return existing
    }
    const tab = toTerminalTab({ id: sessionId, title, readonly })
    openTab(tab)
    return tab
  }

  /** 新建终端标签：校验可用性后向主进程起一个 pty。 */
  async function openTerminalTab(): Promise<DetailTab | null> {
    const api = window.api?.terminal
    if (!api || !cwd.value) return null
    const availability = await api.availability().catch(() => null)
    if (!availability?.available) return null
    const created = await api.create({ cwd: cwd.value }).catch(() => null)
    if (!created) return null
    const tab = toTerminalTab(created.info)
    openTab(tab)
    return tab
  }

  /**
   * 连接一台 SSH 服务器并开成终端页签。
   *
   * SSH 会话不走 node-pty、也不依赖当前目录（cwd 是 user@host），
   * 所以不做本地 availability 检查、也不要求 cwd——主进程 sshProfileId 校验失败会抛中文错误。
   */
  async function openSshTab(profileId: string): Promise<DetailTab | null> {
    const api = window.api?.terminal
    if (!api || !profileId) return null
    const created = await api.create({ sshProfileId: profileId }).catch(() => null)
    if (!created) return null
    const tab = toTerminalTab(created.info)
    // openTab 落桶需要目录已 setCwd：从 SSH 维护页跳回来时工作目录可能还没加载完，
    // 短等一下；还不行就把页签攒进 pendingSshTabs，cwd 落定后由 watch 补开。
    // 连接本身不受影响（主进程侧会话已建好）。
    for (let waited = 0; !cwd.value && waited < 500; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!cwd.value) {
      pendingSshTabs.value = [...pendingSshTabs.value, tab]
      return tab
    }
    openTab(tab)
    return tab
  }

  return {
    dockedVisible,
    open,
    setOpen,
    toggleOpen,
    width,
    setWidth,
    poppedOut,
    cwd,
    tabs,
    activeId,
    activeTab,
    setCwd,
    reloadBucket,
    setActive,
    openTab,
    updateTab,
    removeTab,
    reorderTabs,
    reconcile,
    closeTab,
    openBrowserTab,
    adoptBrowserTab,
    openTerminalTab,
    openSshTab,
    openTerminalSession,
    toBrowserTab,
    toTerminalTab
  }
})
