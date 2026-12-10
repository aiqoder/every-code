<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute } from 'vue-router'
import PopoutIcon from '@/components/icons/PopoutIcon.vue'
import ChevronRightIcon from '@/components/icons/ChevronRightIcon.vue'
import XIcon from '@/components/icons/XIcon.vue'
import BrowserIcon from '@/components/icons/BrowserIcon.vue'
import TerminalPromptIcon from '@/components/icons/TerminalPromptIcon.vue'
import HistoryIcon from '@/components/icons/HistoryIcon.vue'
import NewTabMenu from './NewTabMenu.vue'
import SshManagerDialog from './SshManagerDialog.vue'
import BrowserTabView from './BrowserTabView.vue'
import TerminalTabView from './TerminalTabView.vue'
import SessionListView from './SessionListView.vue'
import { useDetailPanelStore, type DetailTab } from '@/stores/detailPanelStore'
import { listConversations, type Conversation } from '@/api/conversations'
import { routeWorkspaceId } from '@/api/workspaces'
import { hiddenRegistry } from '@/lib/hiddenConversations'
import { useSessionStore } from '@/stores/sessionStore'
import type { RunRecord } from '@/stores/runStore'

/**
 * 右侧详情面板：浏览器 / 终端两种标签的停靠容器。编辑器不在面板里，主区域页签负责它。
 *
 * 面板顶部有一排快捷图标：历史会话（当前目录的会话列表），以及浏览器 / 终端一组
 * （移入这组弹出「新建页签」下拉）。切到历史会话时浏览器标签必须挂起，
 * 否则 WebContentsView 会盖在列表上面。
 *
 * 标签状态按目录分桶，存在 detailPanelStore 里；本组件只负责三件事：
 * 1. 把当前目录告诉 store（切目录时对账标签）；
 * 2. 画出视图切换行、标签栏、空状态；
 * 3. 汇总「挂起」信号传给浏览器标签——浮层打开、切到历史会话、失焦时，
 *    WebContentsView 必须显式隐藏，否则会盖在这些界面之上。
 */
const props = defineProps<{
  /** 当前工作目录 */
  dir: string
  /** 目录展示名 */
  dirLabel?: string
  /** 外部要求挂起：DevOverlay / 对话弹层 / 进程面板等盖住了面板 */
  suspended?: boolean
  /** docked：主窗口里像独立窗口的浮动卡片；standalone：独立窗口里的整块面板 */
  mode?: 'docked' | 'standalone'
  /** 目录所属空间；弹出窗口从路由带入，停靠态由 ChatView 传入 */
  workspaceId?: number
  /** 停靠态可直接注入会话列表；弹出态由本组件自己加载同一份服务端数据 */
  conversations?: Conversation[]
  /** 当前激活会话 id，用于在列表里高亮 */
  conversationId?: number | null
  /** 会话运行记录：列表里显示运行/跑完/失败提示 */
  runs?: Record<number, RunRecord>
}>()

const emit = defineEmits<{
  'open-file': [rel: string]
  /** 停靠态点「弹出」 */
  popout: []
  /** 独立窗口点「收回」 */
  dock: []
  /** 独立窗口点关闭 */
  close: []
  /** 历史会话列表里点了某个会话 */
  'select-conversation': [id: number]
  'rename-conversation': [id: number]
  'remove-conversation': [id: number]
  /** 点掉跑完/失败的提示 */
  'acknowledge-run': [id: number]
}>()

const store = useDetailPanelStore()
const { tabs, activeId, dockedVisible } = storeToRefs(store)
const route = useRoute()
const session = useSessionStore()

const menuRef = ref<InstanceType<typeof NewTabMenu> | null>(null)
/** SSH 服务器管理弹窗：从终端下拉的「维护服务器…」打开。 */
const sshManagerOpen = ref(false)

// 标签栏横向滚动条：原生条隐藏，悬停时用绝对定位的细条，不占高度。
const tabStripEl = ref<HTMLElement | null>(null)
const tabHover = ref(false)
const tabCanScroll = ref(false)
const tabThumbWidth = ref(0)
const tabThumbLeft = ref(0)
let tabResizeObserver: ResizeObserver | null = null
let tabDrag: {
  startX: number
  startLeft: number
  max: number
  track: number
  thumb: number
} | null = null
/** 「＋」菜单展开时也算挂起，否则 WebContentsView 会盖住菜单。 */
const menuOpen = ref(false)
/** 面板搬家后让页面重新上报矩形（与 BrowserTabView 里的同名常量对应）。 */
const RESYNC_EVENT = 'everycode:browser-resync'
/** 浏览器主进程事件的退订函数：标签标题同步、被主进程关闭（淘汰/窗口销毁）时摘标签。 */
const browserOffs = ref<{
  off: (() => void) | null
  changed: (() => void) | null
  closed: (() => void) | null
  openRequest: (() => void) | null
  openInPanel: (() => void) | null
  tabCreated: (() => void) | null
}>({
  off: null,
  changed: null,
  closed: null,
  openRequest: null,
  openInPanel: null,
  tabCreated: null
})

const standalone = computed(() => props.mode === 'standalone')

/**
 * 左缘拖拽调整面板宽度（仅停靠态）。宽度 = 窗口右边界到指针的距离，
 * 夹在 store 的 [MIN_DETAIL_WIDTH, MAX_DETAIL_WIDTH]；拖动中用 rAF 节流，
 * 每一帧都顺手让浏览器标签重新贴一次矩形，否则网页会停在旧尺寸上。
 */
const resizing = ref(false)
let resizeRaf = 0
let pendingWidth = 0

function flushResize(): void {
  resizeRaf = 0
  store.setWidth(pendingWidth)
  window.dispatchEvent(new Event(RESYNC_EVENT))
}

function onResizeMove(event: PointerEvent): void {
  pendingWidth = window.innerWidth - event.clientX
  if (!resizeRaf) resizeRaf = requestAnimationFrame(flushResize)
}

function stopResize(): void {
  if (!resizing.value) return
  resizing.value = false
  if (resizeRaf) {
    cancelAnimationFrame(resizeRaf)
    resizeRaf = 0
    store.setWidth(pendingWidth)
  }
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', stopResize)
  window.removeEventListener('pointercancel', stopResize)
  // 松手后再补一次，确保 WebContentsView 落在最终矩形上
  window.dispatchEvent(new Event(RESYNC_EVENT))
}

function startResize(event: PointerEvent): void {
  if (standalone.value || event.button !== 0) return
  event.preventDefault()
  resizing.value = true
  pendingWidth = window.innerWidth - event.clientX
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', stopResize)
  window.addEventListener('pointercancel', stopResize)
}

/**
 * 面板顶部视图：history=会话列表，more=浏览器/终端标签。
 * 默认停在会话列表：面板常驻，打开软件第一眼就该看到这个目录有哪些对话。
 */
const panelView = ref<'more' | 'history'>('history')

/** 当前目录所属空间：停靠态走 prop，弹出态走路由 query。 */
const workspaceId = computed(
  () => props.workspaceId ?? routeWorkspaceId(route.query.workspaceId) ?? 0
)

/**
 * 会话列表只有这一份组件实现。
 * 停靠态沿用 ChatView 已加载的数据；弹出态是另一个渲染进程，自己按同样的
 * 「空间 + 目录 + 隐藏子会话」口径加载服务端数据，不再依赖父组件喂 props。
 */
const localConversations = ref<Conversation[]>([])
const sessionsLoading = ref(false)
const sessionsError = ref('')
const activeConversationId = ref<number | null>(props.conversationId ?? null)
const shownConversations = computed(() => props.conversations ?? localConversations.value)
let sessionLoadGeneration = 0
let offActiveConversation: (() => void) | null = null
let offConversationsChanged: (() => void) | null = null
/** 终端会话增删通知的退订句柄（AI 页签出现/自动撤掉时对账清理死页签用） */
let offTerminalChanged: (() => void) | null = null

async function loadSessions(): Promise<void> {
  if (!standalone.value || !props.dir) return
  const generation = ++sessionLoadGeneration
  sessionsLoading.value = true
  sessionsError.value = ''
  try {
    const list = await listConversations(session.clientId, workspaceId.value)
    if (generation !== sessionLoadGeneration) return
    const hidden = hiddenRegistry(session.apiBase, session.clientId)
    const target = props.dir.trim()
    localConversations.value = list.filter(
      (item) =>
        (item.workspaceId ?? 0) === workspaceId.value &&
        (item.workspace || '').trim() === target &&
        !hidden.isHidden(item.id)
    )
  } catch (err) {
    if (generation !== sessionLoadGeneration) return
    sessionsError.value = err instanceof Error ? err.message : '读取会话列表失败'
  } finally {
    if (generation === sessionLoadGeneration) sessionsLoading.value = false
  }
}

watch(
  [() => props.dir, workspaceId, () => session.apiBase, () => session.apiKey],
  () => {
    if (standalone.value) void loadSessions()
  },
  { immediate: true }
)

watch(
  () => props.conversationId,
  (id) => {
    activeConversationId.value = id ?? null
  }
)

/** 弹出态把动作交回主窗口，停靠态仍走父组件；业务实现始终只有 ChatView 一份。 */
function selectSession(id: number): void {
  activeConversationId.value = id
  if (standalone.value) window.api?.detailWindow?.selectConversation(id)
  else emit('select-conversation', id)
}

function renameSession(id: number): void {
  if (standalone.value) window.api?.detailWindow?.renameConversation(id)
  else emit('rename-conversation', id)
}

function removeSession(id: number): void {
  if (standalone.value) window.api?.detailWindow?.removeConversation(id)
  else emit('remove-conversation', id)
}

function acknowledgeSessionRun(id: number): void {
  if (standalone.value) window.api?.detailWindow?.acknowledgeRun(id)
  else emit('acknowledge-run', id)
}

/**
 * 切视图。切回「更多」时要重新上报矩形：浏览器标签在历史会话期间是挂起的，
 * WebContentsView 已被隐藏，回来得重新摆一次位置，否则那片区域是空白。
 */
function setPanelView(view: 'more' | 'history'): void {
  if (panelView.value === view) return
  panelView.value = view
  if (view === 'more') {
    void nextTick(() => window.dispatchEvent(new Event(RESYNC_EVENT)))
  }
}

/** 外部（ChatView）要往「更多」视图塞页签时用：关掉历史会话、露出标签栏。 */
defineExpose({
  showMore: () => setPanelView('more')
})

/** macOS 独立窗口带红绿灯：标题栏留出左侧按钮位，别压住第一个标签。 */
const standalonePad = computed(() =>
  standalone.value && /Mac/i.test(navigator.userAgent) ? 'pl-[78px]' : ''
)

function requestDock(): void {
  emit('dock')
}

function requestClose(): void {
  emit('close')
}

/** 重新算标签栏滑块：宽度按可视比例，位置按 scrollLeft。 */
function syncTabScroll(): void {
  const el = tabStripEl.value
  if (!el) return
  const max = el.scrollWidth - el.clientWidth
  tabCanScroll.value = max > 1
  if (max <= 1) {
    tabThumbLeft.value = 0
    tabThumbWidth.value = 0
    return
  }
  const width = Math.max(24, (el.clientWidth * el.clientWidth) / el.scrollWidth)
  tabThumbWidth.value = width
  tabThumbLeft.value = (el.scrollLeft / max) * Math.max(0, el.clientWidth - width)
}

function onTabThumbDown(event: PointerEvent): void {
  const el = tabStripEl.value
  if (!el || event.button !== 0) return
  event.preventDefault()
  tabHover.value = true
  tabDrag = {
    startX: event.clientX,
    startLeft: el.scrollLeft,
    max: el.scrollWidth - el.clientWidth,
    track: el.clientWidth,
    thumb: tabThumbWidth.value
  }
  window.addEventListener('pointermove', onTabThumbMove)
  window.addEventListener('pointerup', onTabThumbUp)
}

function onTabThumbMove(event: PointerEvent): void {
  const el = tabStripEl.value
  const drag = tabDrag
  if (!el || !drag) return
  const span = drag.track - drag.thumb
  if (span <= 0 || drag.max <= 0) return
  el.scrollLeft = drag.startLeft + ((event.clientX - drag.startX) / span) * drag.max
}

function onTabThumbUp(): void {
  tabDrag = null
  window.removeEventListener('pointermove', onTabThumbMove)
  window.removeEventListener('pointerup', onTabThumbUp)
}

/**
 * 独立窗口里也能看到同一个终端：主进程已经把用户会话的输出改成广播，并允许跨窗口
 * attach，所以不再过滤用户终端——面板弹出去以后终端页签要跟着过去。
 */
const visibleTabs = computed(() => tabs.value)

/** 激活标签在当前视图里不可用时落到第一个可见标签。 */
const shownActiveId = computed(() =>
  visibleTabs.value.some((tab) => tab.id === activeId.value)
    ? activeId.value
    : visibleTabs.value[0]?.id || ''
)

const activeTab = computed<DetailTab | null>(
  () => visibleTabs.value.find((tab) => tab.id === shownActiveId.value) || null
)

const isEmpty = computed(() => visibleTabs.value.length === 0)

/** 面板自身是否需要把自己算作“可见”。折叠 / 还没落到目录 / 停在历史会话时浏览器必须挂起。 */
const panelVisible = computed(
  () => (standalone.value || dockedVisible.value) && panelView.value === 'more'
)

/**
 * 收起 / 展开切换后重新上报矩形：收起时 WebContentsView 已被隐藏，
 * 展开时占位 div 尚未完成布局，等一帧再让浏览器标签重新贴上去。
 */
watch(panelVisible, (visible) => {
  if (visible) void nextTick(() => window.dispatchEvent(new Event(RESYNC_EVENT)))
})

/** 标签增删/激活变化后（含异步新建）重新对齐一次矩形：新标签的占位 div 刚布局完。 */
watch([() => tabs.value.length, activeId], () => {
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')))
  void nextTick(syncTabScroll)
})

watch([() => visibleTabs.value.length, shownActiveId], () => {
  void nextTick(syncTabScroll)
})

/**
 * 切目录 / 挂载时：先把目录告诉 store（恢复本地持久化的标签），再和主进程对账。
 * 面板常驻打开，不存在「折叠时预先对账」的情况。
 */
function setCwd(): void {
  if (!props.dir) return
  store.setCwd(props.dir)
  void store.reconcile(props.dir).then(() => {
    // 刚挂载的面板（尤其从停靠态弹出来的独立窗口）里的页面需要重新报一次矩形，
    // 否则 WebContentsView 还停在原来那个窗口算出来的位置上，这里就是一片空白。
    void nextTick(() => window.dispatchEvent(new Event(RESYNC_EVENT)))
  })
}

watch(() => props.dir, setCwd)

function setActive(id: string): void {
  store.setActive(id)
}

/**
 * 关标签。面板常驻打开：停靠态关掉最后一个标签也不折叠，留着空状态让用户接着
 * 开新标签；只有独立窗口才在空掉时整扇关掉。store.closeTab 是同步摘标签、
 * 异步销毁主进程资源，所以不等 await 就能判断「是不是最后一个」。
 */
function closeTab(id: string): void {
  const destroying = store.closeTab(id)
  if (visibleTabs.value.length === 0 && standalone.value) emit('close')
  void destroying
}

function closeActive(): void {
  if (activeTab.value) closeTab(activeTab.value.id)
}

async function openBrowser(): Promise<void> {
  setPanelView('more')
  const tab = await store.openBrowserTab()
  if (tab) menuOpen.value = false
}

/**
 * AI 让应用窗口打开网页：主进程把导航拦下来转到这里，在面板里开标签。
 * 已经开过同一个地址就直接切过去，避免每问一次 AI 就多一个重复标签。
 */
async function openInPanel(url: string): Promise<void> {
  if (!url) return
  store.setOpen(true)
  setPanelView('more')
  const existing = tabs.value.find((tab) => tab.kind === 'browser' && tab.url === url)
  if (existing) {
    store.setActive(existing.id)
    return
  }
  await store.openBrowserTab(url)
}

async function openTerminal(): Promise<void> {
  setPanelView('more')
  const tab = await store.openTerminalTab()
  if (tab) menuOpen.value = false
}

/** 下拉里点了一台 SSH 服务器：连上后开成终端页签。 */
async function openSsh(profileId: string): Promise<void> {
  setPanelView('more')
  const tab = await store.openSshTab(profileId)
  if (tab) menuOpen.value = false
}

/**
 * 把当前激活的终端页签上报给主进程：shell_exec 的 session_id="active"
 * 默认操作它。只报可写页签（AI 只读镜像不算），面板卸载时清掉。
 * 跟 store 的激活态而不是 shownActiveId——停在历史会话视图时终端仍应保持激活。
 */
watch(
  () => {
    const tab = tabs.value.find((item) => item.id === activeId.value)
    return tab && tab.kind === 'terminal' && !tab.readonly && tab.terminalSessionId
      ? tab.terminalSessionId
      : null
  },
  (id) => window.api?.terminal?.setActive(id),
  { immediate: true }
)
onBeforeUnmount(() => window.api?.terminal?.setActive(null))

/** 标签栏在「更多」视图里，停在历史会话时先切回来再弹菜单。 */
function openMenu(): void {
  if (panelView.value === 'more') {
    menuRef.value?.openCreateMenu()
    return
  }
  setPanelView('more')
  void nextTick(() => menuRef.value?.openCreateMenu())
}

/** 键盘：面板内 ⌘T 弹菜单、⌘W 关当前标签。焦点在浏览器页面里时走主进程 IPC。 */
function onKeydown(event: KeyboardEvent): void {
  const meta = event.metaKey || event.ctrlKey
  if (!meta || event.shiftKey || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 't') {
    event.preventDefault()
    event.stopPropagation()
    openMenu()
    return
  }
  if (key === 'w') {
    event.preventDefault()
    event.stopPropagation()
    closeActive()
  }
}

// ---- 浏览器标签归属 ----

function tabId(tab: DetailTab): string {
  return tab.id
}

onMounted(() => {
  setCwd()
  // 终端会话增删（AI 页签运行时出现、结束停留期后自动撤掉）：及时对账，
  // 否则页签只在挂载时对一次账，桶里会攒下注册表里早已不存在的死页签
  offTerminalChanged =
    window.api?.terminal?.onChanged(() => {
      if (props.dir) void store.reconcile(props.dir)
    }) ?? null
  window.addEventListener('resize', syncTabScroll)
  if (tabStripEl.value) {
    tabResizeObserver = new ResizeObserver(() => syncTabScroll())
    tabResizeObserver.observe(tabStripEl.value)
  }
  void nextTick(syncTabScroll)
  if (standalone.value) {
    void loadSessions()
    window.api?.detailWindow?.requestActive()
    offActiveConversation =
      window.api?.detailWindow?.onActiveConversation((id) => {
        activeConversationId.value = id
      }) ?? null
    offConversationsChanged =
      window.api?.detailWindow?.onConversationsChanged(() => {
        void loadSessions()
      }) ?? null
  }
  const browser = window.api?.browser
  // 页面内聚焦时按 ⌘W：主进程拦下来转到这里，关掉对应浏览器标签
  browserOffs.value.off =
    browser?.onCloseHotkey((event) => {
      const hit = tabs.value.find(
        (tab) => tab.kind === 'browser' && tab.browserTabId === event.tabId
      )
      if (hit) closeTab(hit.id)
    }) ?? null
  // 标题/地址变化同步到标签栏（不改变激活态）
  browserOffs.value.changed =
    browser?.onChanged((event) => {
      const hit = tabs.value.find(
        (tab) => tab.kind === 'browser' && tab.browserTabId === event.tab.id
      )
      if (!hit) return
      store.updateTab(hit.id, {
        label: event.tab.title || event.tab.url,
        url: event.tab.url,
        faviconUrl: event.tab.faviconUrl
      })
    }) ?? null
  // 主进程关了标签（超上限淘汰、窗口销毁）：本地也摘掉，避免点开一个死标签
  browserOffs.value.closed =
    browser?.onClosed((event) => {
      const hit = tabs.value.find(
        (tab) => tab.kind === 'browser' && tab.browserTabId === event.tabId
      )
      if (hit) store.removeTab(hit.id)
    }) ?? null
  // 页面里点了 target=_blank / window.open：不弹系统浏览器，在面板里开新标签
  browserOffs.value.openRequest =
    browser?.onOpenRequest((event) => {
      void store.openBrowserTab(event.url)
    }) ?? null
  // 应用窗口被要求跳到外部网页（AI / CDP 导航）：在面板里打开，界面不跟着走
  browserOffs.value.openInPanel =
    browser?.onOpenInPanel((event) => {
      void openInPanel(event.url)
    }) ?? null
  // AI 用内置工具在面板里开了网页：主进程已经建好标签，这里只登记 + 激活，
  // 不能再调 create，否则同一个页面会出现两个标签。
  browserOffs.value.tabCreated =
    browser?.onTabCreated((event) => {
      setPanelView('more')
      store.adoptBrowserTab(event.tab)
      void nextTick(() => window.dispatchEvent(new Event(RESYNC_EVENT)))
    }) ?? null
})

onBeforeUnmount(() => {
  stopResize()
  offActiveConversation?.()
  offActiveConversation = null
  offConversationsChanged?.()
  offConversationsChanged = null
  offTerminalChanged?.()
  offTerminalChanged = null
  window.removeEventListener('resize', syncTabScroll)
  window.removeEventListener('pointermove', onTabThumbMove)
  window.removeEventListener('pointerup', onTabThumbUp)
  tabResizeObserver?.disconnect()
  tabResizeObserver = null
  browserOffs.value.off?.()
  browserOffs.value.off = null
  browserOffs.value.changed?.()
  browserOffs.value.changed = null
  browserOffs.value.closed?.()
  browserOffs.value.closed = null
  browserOffs.value.openRequest?.()
  browserOffs.value.openRequest = null
  browserOffs.value.openInPanel?.()
  browserOffs.value.openInPanel = null
  browserOffs.value.tabCreated?.()
  browserOffs.value.tabCreated = null
})
</script>

<template>
  <aside
    v-show="standalone || dockedVisible"
    class="detail-panel flex h-full min-h-0 shrink-0 flex-col"
    :class="standalone ? 'relative w-full p-0' : 'fixed inset-y-0 right-0 z-30 py-2 pr-2 pl-0.5'"
    :style="standalone ? undefined : { width: `${store.width}px` }"
    aria-label="详情面板"
  >
    <!-- 左缘拖拽条：只有停靠态才需要，独立窗口自己带标题栏 -->
    <div
      v-if="!standalone"
      class="detail-resize-handle"
      :class="{ 'is-active': resizing }"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整详情面板宽度"
      @pointerdown="startResize"
    />
    <div
      class="detail-shell flex h-full min-h-0 flex-col overflow-hidden"
      :class="
        standalone
          ? 'bg-[var(--ec-canvas)]'
          : 'rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)]'
      "
    >
      <!-- 面板头部：第一行是历史会话、浏览器/终端组（移入弹新建下拉）与窗口按钮，第二行是标签栏 -->
      <div class="detail-header detail-header--drag flex shrink-0 flex-col">
        <div
          class="flex shrink-0 items-center gap-1"
          :class="[standalone ? 'h-12 px-3' : 'h-10 px-2', standalonePad]"
        >
          <div
            class="flex shrink-0 items-center gap-0.5 rounded-lg bg-[var(--ec-canvas-inset)] p-0.5"
          >
            <button
              type="button"
              class="detail-view-btn"
              :class="{ 'is-on': panelView === 'history' }"
              title="历史会话"
              aria-label="历史会话"
              :aria-pressed="panelView === 'history'"
              @click="setPanelView('history')"
            >
              <HistoryIcon width="14" height="14" />
            </button>
          </div>
          <NewTabMenu
            ref="menuRef"
            class="shrink-0"
            :disabled="!dir"
            :allow-terminal="!standalone"
            @update:open="(value) => (menuOpen = value)"
            @browser="openBrowser"
            @terminal="openTerminal"
            @ssh="openSsh"
            @manage="sshManagerOpen = true"
          >
            <div
              class="detail-create-group flex shrink-0 items-center rounded-lg bg-[var(--ec-canvas-inset)] p-0.5"
            >
              <button
                type="button"
                class="detail-view-btn"
                title="浏览器"
                aria-label="浏览器"
                @click="openBrowser"
              >
                <BrowserIcon width="14" height="14" />
              </button>
              <button
                type="button"
                class="detail-view-btn"
                title="终端"
                aria-label="终端"
                :disabled="standalone"
                @click="openTerminal"
              >
                <TerminalPromptIcon width="14" height="14" />
              </button>
            </div>
          </NewTabMenu>
          <span class="min-w-0 flex-1" />

          <template v-if="standalone">
            <button
              type="button"
              class="detail-window-btn"
              title="收回停靠面板"
              aria-label="收回停靠面板"
              @click="requestDock"
            >
              <PopoutIcon width="14" height="14" class="rotate-180" />
            </button>
            <button
              type="button"
              class="detail-window-btn"
              title="关闭窗口"
              aria-label="关闭窗口"
              @click="requestClose"
            >
              <XIcon width="14" height="14" />
            </button>
          </template>
          <template v-else>
            <button
              type="button"
              class="detail-window-btn"
              title="在独立窗口中打开"
              aria-label="在独立窗口中打开"
              @click="emit('popout')"
            >
              <PopoutIcon width="14" height="14" />
            </button>
            <button
              type="button"
              class="detail-window-btn"
              title="收起详情面板"
              aria-label="收起详情面板"
              @click="store.setOpen(false)"
            >
              <ChevronRightIcon width="14" height="14" />
            </button>
          </template>
        </div>

        <!-- 标签栏只在「更多」视图里出现；停在历史会话时整行收起；没有标签时不显示 -->
        <div
          v-if="panelView === 'more' && visibleTabs.length > 0"
          class="flex h-10 shrink-0 items-center gap-1 px-1.5"
          :class="{ 'h-12 px-3': standalone }"
        >
          <div
            class="relative flex min-w-0 flex-1 self-stretch items-center"
            @pointerenter="tabHover = true"
            @pointerleave="tabHover = false"
          >
            <div
              ref="tabStripEl"
              class="detail-tabs flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
              @scroll="syncTabScroll"
            >
              <button
                v-for="tab in visibleTabs"
                :key="tab.id"
                type="button"
                class="detail-tab"
                :class="{ 'detail-tab--active': tab.id === shownActiveId }"
                :title="tab.label"
                @click="setActive(tab.id)"
              >
                <BrowserIcon
                  v-if="tab.kind === 'browser'"
                  width="12"
                  height="12"
                  class="shrink-0"
                />
                <TerminalPromptIcon v-else width="12" height="12" class="shrink-0" />
                <span class="truncate">{{ tab.label }}</span>
                <span
                  class="detail-tab__close"
                  role="button"
                  tabindex="-1"
                  title="关闭标签"
                  @click.stop="closeTab(tab.id)"
                >
                  <XIcon width="10" height="10" />
                </span>
              </button>
            </div>
            <div
              v-if="tabCanScroll"
              class="detail-tab-scrollbar"
              :class="{ 'is-visible': tabHover }"
            >
              <div
                class="detail-tab-thumb"
                :style="{
                  width: `${tabThumbWidth}px`,
                  transform: `translateX(${tabThumbLeft}px)`
                }"
                @pointerdown="onTabThumbDown"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- 历史会话：当前目录的会话列表，点一行就切到那个会话 -->
      <div v-show="panelView === 'history'" class="min-h-0 flex-1">
        <SessionListView
          class="h-full"
          :conversations="shownConversations"
          :active-id="activeConversationId"
          :workspace="dir"
          :dir-label="props.dirLabel"
          :runs="props.runs"
          :loading="sessionsLoading"
          :error="sessionsError"
          @select="selectSession"
          @rename="renameSession"
          @remove="removeSession"
          @acknowledge="acknowledgeSessionRun"
        />
      </div>

      <!-- 内容区：所有标签常驻叠放，只显示激活的（切回时终端画面、文件展开态都还在） -->
      <div
        v-show="panelView === 'more'"
        class="relative min-h-0 flex-1"
        @keydown.capture="onKeydown"
      >
        <div
          v-for="tab in visibleTabs"
          :key="tabId(tab)"
          class="absolute inset-1.5"
          :style="{ visibility: tab.id === shownActiveId ? 'visible' : 'hidden' }"
        >
          <BrowserTabView
            v-if="tab.kind === 'browser' && tab.browserTabId"
            :tab-id="tab.browserTabId"
            :active="tab.id === shownActiveId && panelVisible"
            :suspended="!!props.suspended || menuOpen || panelView !== 'more'"
            :initial-url="tab.url"
            @update:url="(url) => store.updateTab(tab.id, { url })"
          />
          <TerminalTabView
            v-else-if="tab.terminalSessionId"
            :session-id="tab.terminalSessionId"
            :cwd="dir"
            :readonly="tab.readonly"
            :active="tab.id === shownActiveId && panelVisible"
            @exit="
              () => {
                if (!tab.readonly) closeTab(tab.id)
              }
            "
          />
        </div>

        <!-- 空状态 -->
        <div
          v-if="isEmpty"
          class="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center"
        >
          <p class="text-sm text-[var(--ec-fg-muted)]">这个目录还没有标签</p>
          <button
            type="button"
            class="flex items-center gap-1.5 rounded-lg border border-[var(--ec-border)] px-3 py-1.5 text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
            :disabled="!dir"
            @click="openMenu"
          >
            <span class="text-base leading-none">＋</span>
            新建标签页
          </button>
          <p class="max-w-[240px] text-[11px] leading-relaxed text-[var(--ec-fg-muted)]">
            浏览器和终端都在这里打开，按目录分别保存
          </p>
        </div>
      </div>
    </div>
  </aside>

  <!-- 区块: SSH 服务器管理弹窗 · .ssh-manager-dialog -->
  <SshManagerDialog v-model:show="sshManagerOpen" @connect="openSsh" />
</template>

<style scoped>
/* 左缘拖拽条：贴在面板最左边，命中区略宽于视觉线；拖起来或悬停时亮一条细线 */
.detail-resize-handle {
  position: absolute;
  inset-block: 0;
  left: -3px;
  z-index: 10;
  width: 7px;
  cursor: col-resize;
  -webkit-app-region: no-drag;
}

.detail-resize-handle::after {
  content: '';
  position: absolute;
  inset-block: 12px;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  border-radius: 999px;
  background: transparent;
  transition: background 120ms ease;
}

.detail-resize-handle:hover::after,
.detail-resize-handle.is-active::after {
  background: var(--ec-accent);
}

/*
 * 标签栏底色由内容色推出：亮色下比内容深一档、暗色下比内容浅一档，
 * 两边都能和选中页签（= 内容色）拉开层次，页签才有立体感。
 */
.detail-header {
  background: color-mix(in srgb, var(--ec-fg) 7%, var(--ec-canvas));
}

/*
 * 页签按 Chrome 的形态做：整块占满栏高（上下各让 4px），只靠底色的深浅和高亮
 * 区分选中项，不再画描边；关闭按钮平时隐藏，鼠标移上才出现。
 */
.detail-tab {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  max-width: 200px;
  /* 上下各留 4px，页签在标签栏里垂直居中，和右侧的系统按钮/窗口按钮齐平 */
  height: calc(100% - 8px);
  min-width: 0;
  border: 0;
  border-radius: 9px;
  background: transparent;
  padding: 0 9px;
  font-size: 12px;
  color: var(--ec-fg-muted);
  cursor: default;
}

.detail-tab:hover {
  background: color-mix(in srgb, var(--ec-fg) 7%, transparent);
  color: var(--ec-fg);
}

.detail-tab--active,
.detail-tab--active:hover {
  background: var(--ec-canvas);
  color: var(--ec-fg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.detail-tabs {
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.detail-tabs::-webkit-scrollbar {
  display: none;
}

.detail-tab-scrollbar {
  position: absolute;
  right: 0;
  top: 0;
  left: 0;
  height: 3px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 140ms ease;
  -webkit-app-region: no-drag;
}

.detail-tab-scrollbar.is-visible {
  opacity: 1;
}

.detail-tab-thumb {
  height: 100%;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ec-fg-muted) 55%, transparent);
  pointer-events: auto;
  cursor: grab;
  -webkit-app-region: no-drag;
}

.detail-tab-thumb:active {
  cursor: grabbing;
}

/* 关闭按钮：悬停或选中才浮现，和 Chrome 一样把位置留给标题 */
.detail-tab__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: 4px;
  padding: 1px;
  color: var(--ec-fg-muted);
  opacity: 0;
  transition: opacity 120ms ease;
}

.detail-tab:hover .detail-tab__close,
.detail-tab--active .detail-tab__close {
  opacity: 1;
}

.detail-tab__close:hover {
  background: color-mix(in srgb, var(--ec-fg) 12%, transparent);
  color: var(--ec-fg);
}

/* 独立窗口的标题栏可以拖动；按钮和标签仍要能点。 */
.detail-header--drag {
  -webkit-app-region: drag;
}

.detail-header--drag button,
.detail-header--drag .detail-tab,
.detail-header--drag .detail-window-btn {
  -webkit-app-region: no-drag;
}

.detail-window-btn {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 5px;
  color: var(--ec-fg-muted);
}

.detail-window-btn:hover {
  background: var(--ec-canvas-inset);
  color: var(--ec-fg);
}

/* 视图切换按钮：两枚图标装在浅底胶囊里，选中的那枚提亮成内容色 */
.detail-view-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 22px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ec-fg-muted);
}

.detail-view-btn:hover:not(:disabled) {
  color: var(--ec-fg);
}

.detail-view-btn:disabled {
  cursor: default;
  opacity: 0.35;
}

.detail-view-btn.is-on {
  background: var(--ec-canvas);
  color: var(--ec-fg);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
</style>
