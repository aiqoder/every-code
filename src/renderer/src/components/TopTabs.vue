<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { useAnchoredPop } from '@/components/ui/useAnchoredPop'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import WorkspaceIcon from '@/components/WorkspaceIcon.vue'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useWorkspaceTabsStore } from '@/stores/workspaceTabsStore'
import { useProcessManagerStore } from '@/stores/processManagerStore'
import { requestUpdateCheck } from '@/lib/updateCheck'
import { routeWorkspaceId } from '@/api/workspaces'
import brandIcon from '../../../../resources/icon.png'

const session = useSessionStore()
const spaces = useWorkspaceStore()
const tabs = useWorkspaceTabsStore()
const processManager = useProcessManagerStore()
const route = useRoute()
const router = useRouter()

const mac = window.electron?.process.platform === 'darwin'

type TabId = 'home' | 'agents' | 'settings'

const MAIN_TABS: Record<TabId, { name: 'home' | 'agents' | 'settings' }> = {
  home: { name: 'home' },
  agents: { name: 'agents' },
  settings: { name: 'settings' }
}

/** 空间页面（对话/任务）都归属当前打开的空间 tab。 */
const WORKSPACE_ROUTES = new Set(['chat', 'schedules', 'schedule-detail'])
const activeWorkspaceId = computed(() =>
  WORKSPACE_ROUTES.has(String(route.name)) ? routeWorkspaceId(route.query.workspaceId) : undefined
)

/** 打开过的空间 tab，名称和图标以服务端空间列表为准。 */
const spaceTabs = computed(() =>
  tabs.ids
    .map((id) => spaces.items.find((item) => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .map((item) => ({
      key: `space-${item.id}`,
      label: item.name || `工作空间 #${item.id}`,
      icon: item.icon,
      workspaceId: item.id
    }))
)

/**
 * 顶部页签：空间 tab 追加在「主窗口」之后，能力中心和设置仍在最后。
 * main 的页签走固定路由，工作空间 tab 带 workspaceId 回到对话页（空间内页签切换不丢归属）。
 */
const navTabs = computed(() => [
  { key: 'home', id: 'home' as const, label: '主窗口', main: true as const },
  ...spaceTabs.value.map((item) => ({
    key: item.key,
    workspaceId: item.workspaceId,
    icon: item.icon,
    label: item.label,
    main: false as const
  })),
  { key: 'agents', id: 'agents' as const, label: '能力中心', main: true as const },
  { key: 'settings', id: 'settings' as const, label: '设置', main: true as const }
])

/** 空间内的对话、任务都归属当前打开的空间 tab，其余归属各自的固定页签。 */
const activeTab = computed<TabId>(() => {
  switch (route.name) {
    case 'agents':
      return 'agents'
    case 'settings':
    case 'settings-models':
      return 'settings'
    default:
      return 'home'
  }
})
const activeKey = computed(() =>
  activeWorkspaceId.value ? `space-${activeWorkspaceId.value}` : activeTab.value
)

/**
 * 空间列表就绪后按可见空间裁掉失效 tab（空间被删除或换了账号）。
 * 列表还没读到时不裁，避免启动瞬间把本机记录清空。
 */
watch(
  () => [spaces.loading, spaces.error, spaces.items.map((item) => item.id)] as const,
  ([loading, error, ids]) => {
    if (!session.loggedIn || loading || error || !ids.length) return
    tabs.prune(ids)
  },
  { immediate: true }
)

// 从任何入口进入空间（主窗口卡片、任务页跳转、旧深链接）都补上 tab。
watch(
  activeWorkspaceId,
  (id) => {
    if (id) tabs.open(id)
  },
  { immediate: true }
)

const accountLabel = computed(() => {
  try {
    return new URL(session.apiBase).host
  } catch {
    return '密钥'
  }
})

/** 进程管理器是全局浮窗：不挑页面、不挑目录，从账号菜单直接开。 */
function openProcessManager(): void {
  menuOpen.value = false
  processManager.openPanel()
}

const menuOpen = ref(false)
const checking = ref(false)
const appVersion = ref('')
const triggerRef = ref<HTMLElement | null>(null)
const popRef = ref<HTMLElement | null>(null)
const { style: popStyle, prepare } = useAnchoredPop(menuOpen, triggerRef, popRef, () => false)
const updaterReady = typeof window !== 'undefined' && Boolean(window.api?.updater)
const updateLabel = computed(() =>
  appVersion.value ? `检查更新（v${appVersion.value}）` : '检查更新'
)

onClickOutside(
  triggerRef,
  () => {
    menuOpen.value = false
  },
  { ignore: [popRef] }
)

onMounted(() => {
  const updater = window.api?.updater
  if (!updater) return
  void updater
    .version()
    .then((version) => {
      appVersion.value = version
    })
    .catch(() => {
      appVersion.value = ''
    })
})

/** 顶部页签支持左右方向键移动焦点，回车/空格沿用按钮原生行为。 */
function onTabKeydown(event: KeyboardEvent, index: number): void {
  let next = -1
  const total = navTabs.value.length
  if (event.key === 'ArrowRight') next = (index + 1) % total
  else if (event.key === 'ArrowLeft') next = (index - 1 + total) % total
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = total - 1
  if (next < 0) return
  event.preventDefault()
  const nav = (event.currentTarget as HTMLElement | null)?.closest('nav')
  const items = nav?.querySelectorAll<HTMLButtonElement>('.top-tab')
  items?.[next]?.focus()
}

function openMain(id: TabId): void {
  void router.push({ name: MAIN_TABS[id].name })
}

/** 切到空间 tab：空间内页签保持原位置，从别的页面进来时进对话页。 */
function openSpace(workspaceId: number): void {
  if (activeWorkspaceId.value === workspaceId) return
  void router.push({ name: 'chat', query: { workspaceId: String(workspaceId) } })
}

/** 关闭空间 tab：关的是当前空间时回主窗口；其余情况留在原页面。 */
function closeSpace(workspaceId: number): void {
  tabs.close(workspaceId)
  if (activeWorkspaceId.value === workspaceId) void router.push({ name: 'home' })
}

function onTabCloseKeydown(event: KeyboardEvent, workspaceId: number): void {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  event.stopPropagation()
  closeSpace(workspaceId)
}

/** 退出登录后回到主窗口，避免停留在依赖账号的页面。 */
function logout(): void {
  menuOpen.value = false
  session.logout()
  if (route.name !== 'home') void router.push({ name: 'home' })
}

function toggleMenu(): void {
  if (!menuOpen.value) prepare()
  menuOpen.value = !menuOpen.value
}

async function checkUpdate(): Promise<void> {
  if (!updaterReady || checking.value) return
  checking.value = true
  try {
    await requestUpdateCheck()
  } finally {
    checking.value = false
    menuOpen.value = false
  }
}
</script>

<template>
  <header
    class="ec-nav window-drag relative flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] pr-2"
    :class="mac ? 'h-[52px] pl-[84px]' : 'h-12 pl-3'"
  >
    <img :src="brandIcon" alt="Every Buddy" class="h-6 w-6 shrink-0 rounded-[7px]" />

    <nav
      class="-ml-1 flex min-w-0 items-center gap-1 overflow-x-auto"
      aria-label="主导航"
      role="navigation"
    >
      <template v-for="(tab, index) in navTabs" :key="tab.key">
        <button
          v-if="tab.main"
          type="button"
          class="top-tab shrink-0 rounded-lg px-3 py-1.5 text-sm"
          :class="activeKey === tab.key ? 'is-active' : ''"
          :aria-current="activeKey === tab.key ? 'page' : undefined"
          :tabindex="0"
          @keydown="onTabKeydown($event, index)"
          @click="openMain(tab.id)"
        >
          {{ tab.label }}
        </button>
        <div
          v-else
          class="space-tab group flex shrink-0 items-center rounded-lg"
          :class="activeKey === tab.key ? 'is-active' : ''"
        >
          <button
            type="button"
            class="top-tab flex min-w-0 items-center gap-1.5 rounded-lg py-1.5 pl-2.5 pr-1 text-sm"
            :aria-current="activeKey === tab.key ? 'page' : undefined"
            :title="tab.label"
            :tabindex="0"
            @keydown="onTabKeydown($event, index)"
            @click="openSpace(tab.workspaceId)"
          >
            <WorkspaceIcon
              :icon="tab.icon"
              class="h-3.5 w-3.5 shrink-0 text-[var(--ec-fg-muted)]"
            />
            <span class="max-w-40 truncate">{{ tab.label }}</span>
          </button>
          <button
            type="button"
            class="close-btn grid h-5 w-5 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)]"
            :aria-label="`关闭 ${tab.label}`"
            :title="`关闭 ${tab.label}`"
            :tabindex="0"
            @keydown="onTabCloseKeydown($event, tab.workspaceId)"
            @click.stop="closeSpace(tab.workspaceId)"
          >
            <svg viewBox="0 0 16 16" class="h-3 w-3" fill="none" aria-hidden="true">
              <path
                d="M4.5 4.5l7 7M11.5 4.5l-7 7"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
              />
            </svg>
          </button>
        </div>
      </template>
    </nav>

    <div class="ml-auto flex shrink-0 items-center gap-1">
      <button
        ref="triggerRef"
        type="button"
        class="account-trigger flex max-w-56 items-center gap-2 rounded-lg px-2 py-1"
        :aria-expanded="menuOpen"
        aria-haspopup="menu"
        :title="accountLabel"
        @click="toggleMenu"
      >
        <UiAvatar v-if="session.loggedIn" :name="accountLabel" />
        <span
          v-else
          class="grid h-5 w-5 place-items-center rounded-full border border-[color-mix(in_srgb,var(--ec-fg)_22%,transparent)] text-[var(--ec-fg-muted)]"
        >
          <svg viewBox="0 0 16 16" class="h-3 w-3" fill="none" aria-hidden="true">
            <circle cx="8" cy="5.6" r="2.4" stroke="currentColor" stroke-width="1.2" />
            <path
              d="M3.4 13c.5-2.2 2.35-3.5 4.6-3.5s4.1 1.3 4.6 3.5"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linecap="round"
            />
          </svg>
        </span>
        <span class="hidden min-w-0 truncate text-xs text-[var(--ec-fg-muted)] sm:inline">
          {{ session.loggedIn ? accountLabel : '登录' }}
        </span>
      </button>

      <Teleport to="body">
        <div
          v-if="menuOpen"
          ref="popRef"
          class="account-pop ec-stage"
          role="menu"
          :style="popStyle"
          @click.stop
        >
          <button
            type="button"
            class="item server"
            role="menuitem"
            :title="accountLabel"
            @click="menuOpen = false"
          >
            <span class="kicker">当前服务器</span>
            <span class="host">{{ session.loggedIn ? accountLabel : '未设置' }}</span>
          </button>
          <button type="button" class="item" role="menuitem" @click="openProcessManager">
            进程管理器
          </button>
          <button
            type="button"
            class="item"
            role="menuitem"
            :disabled="checking || !updaterReady"
            @click="checkUpdate"
          >
            {{ checking ? '正在检查更新' : updateLabel }}
          </button>
          <button
            v-if="session.loggedIn"
            type="button"
            class="item danger"
            role="menuitem"
            @click="logout"
          >
            退出登录
          </button>
        </div>
      </Teleport>
    </div>
  </header>
</template>

<style scoped>
.top-tab {
  border: 0;
  background: transparent;
  color: var(--ec-fg-muted);
  font: inherit;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

/* 空间 tab 多了以后横向滚动，不显示滚动条免得顶栏变高。 */
nav {
  scrollbar-width: none;
}

nav::-webkit-scrollbar {
  display: none;
}

.top-tab:hover {
  background-color: var(--ec-rail-active);
  color: var(--ec-fg);
}

.top-tab.is-active {
  background-color: var(--ec-rail-active);
  color: var(--ec-accent);
  font-weight: 600;
}

/* 工作空间 tab：整块是高亮单位，关闭按钮只在悬停或选中时露出。 */
.space-tab {
  color: var(--ec-fg-muted);
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

.space-tab:hover {
  background-color: var(--ec-rail-active);
  color: var(--ec-fg);
}

.space-tab.is-active {
  background-color: var(--ec-rail-active);
  color: var(--ec-accent);
}

.space-tab.is-active .top-tab {
  font-weight: 600;
}

/* 内层按钮不再叠一层底色，悬停高亮交给外层整块。 */
.space-tab .top-tab:hover {
  background-color: transparent;
}

.close-btn {
  border: 0;
  background: transparent;
  cursor: pointer;
  opacity: 0;
  transition:
    opacity 0.14s ease,
    background-color 0.14s ease,
    color 0.14s ease;
}

.space-tab:hover .close-btn,
.space-tab.is-active .close-btn,
.close-btn:focus-visible {
  opacity: 1;
}

.close-btn:hover {
  background-color: color-mix(in srgb, var(--ec-fg) 14%, transparent);
  color: var(--ec-fg);
}

.close-btn:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: 1px;
}

.top-tab:focus-visible,
.account-trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.account-trigger {
  border: 0;
  background: transparent;
  color: var(--ec-fg-muted);
  font: inherit;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

.account-trigger:hover {
  background-color: var(--ec-rail-active);
  color: var(--ec-fg);
}

.account-pop {
  box-sizing: border-box;
  overflow: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
}

.item {
  display: flex;
  width: 100%;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-body);
  line-height: 1.35;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.item:hover:not(:disabled) {
  background: var(--surface-hover);
}

.item:disabled {
  cursor: default;
  opacity: 0.6;
}

.item.server {
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 0;
}

.item.danger {
  color: var(--error);
}

.item.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--error) 12%, transparent);
}

.kicker {
  font-size: var(--ec-text-meta);
  line-height: 1.3;
  color: var(--text-muted);
}

.host {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
