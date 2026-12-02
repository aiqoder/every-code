<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import UserIcon from '@/components/icons/UserIcon.vue'
import { onClickOutside } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { useAnchoredPop } from '@/components/ui/useAnchoredPop'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import { useSessionStore } from '@/stores/sessionStore'
import { useProcessManagerStore } from '@/stores/processManagerStore'
import { requestUpdateCheck } from '@/lib/updateCheck'
import brandIcon from '../../../../resources/icon.png'

const session = useSessionStore()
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

/** 顶栏只剩固定页签：主窗口 / 能力中心 / 设置。分组在目录侧栏里切换，不再占顶栏。 */
const navTabs = [
  { key: 'home', id: 'home' as const, label: '主窗口' },
  { key: 'agents', id: 'agents' as const, label: '能力中心' },
  { key: 'settings', id: 'settings' as const, label: '设置' }
] as const

/** 空间内页面（对话/任务）都归「主窗口」高亮。 */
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
  const total = navTabs.length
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
      <button
        v-for="(tab, index) in navTabs"
        :key="tab.key"
        type="button"
        class="top-tab shrink-0 rounded-lg px-3 py-1.5 text-sm"
        :class="activeTab === tab.id ? 'is-active' : ''"
        :aria-current="activeTab === tab.id ? 'page' : undefined"
        :tabindex="0"
        @keydown="onTabKeydown($event, index)"
        @click="openMain(tab.id)"
      >
        {{ tab.label }}
      </button>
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
          <UserIcon class="h-3 w-3" />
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
