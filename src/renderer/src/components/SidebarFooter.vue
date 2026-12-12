<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { onClickOutside } from '@vueuse/core'
import SettingsIcon from '@/components/icons/SettingsIcon.vue'
import UserIcon from '@/components/icons/UserIcon.vue'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import SettingsDialog from '@/components/SettingsDialog.vue'
import { useAnchoredPop } from '@/components/ui/useAnchoredPop'
import { useSessionStore } from '@/stores/sessionStore'
import { useUiStore } from '@/stores/uiStore'
import { useProcessManagerStore } from '@/stores/processManagerStore'
import { requestUpdateCheck } from '@/lib/updateCheck'

/**
 * 侧栏底部：左边账号菜单（服务器 / 进程管理器 / 检查更新 / 退出登录），
 * 右边设置按钮，点开是设置弹窗。
 */
const session = useSessionStore()
const processManager = useProcessManagerStore()
const ui = useUiStore()

const accountLabel = computed(() => {
  try {
    return new URL(session.apiBase).host
  } catch {
    return '密钥'
  }
})

const accountOpen = ref(false)
const checking = ref(false)
const appVersion = ref('')
const triggerRef = ref<HTMLElement | null>(null)
const popRef = ref<HTMLElement | null>(null)
const { style: popStyle, prepare } = useAnchoredPop(accountOpen, triggerRef, popRef, () => false)
const updaterReady = typeof window !== 'undefined' && Boolean(window.api?.updater)
const updateLabel = computed(() =>
  appVersion.value ? `检查更新（v${appVersion.value}）` : '检查更新'
)

onClickOutside(
  triggerRef,
  () => {
    accountOpen.value = false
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

function toggleAccount(): void {
  if (!accountOpen.value) prepare()
  accountOpen.value = !accountOpen.value
}

/** 进程管理器是全局浮窗：不挑页面、不挑目录，从账号菜单直接开。 */
function openProcessManager(): void {
  accountOpen.value = false
  processManager.openPanel()
}

async function checkUpdate(): Promise<void> {
  if (!updaterReady || checking.value) return
  checking.value = true
  try {
    await requestUpdateCheck()
  } finally {
    checking.value = false
    accountOpen.value = false
  }
}

/** 退出登录后登录框会盖住整窗，页面不用跳转。 */
function logout(): void {
  accountOpen.value = false
  session.logout()
}
</script>

<template>
  <div class="flex shrink-0 items-center gap-1 px-2 py-1.5">
    <button
      ref="triggerRef"
      type="button"
      class="account-trigger flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1"
      :aria-expanded="accountOpen"
      aria-haspopup="menu"
      :title="session.loggedIn ? accountLabel : '登录'"
      @click="toggleAccount"
    >
      <UiAvatar v-if="session.loggedIn" :name="accountLabel" />
      <span
        v-else
        class="grid h-5 w-5 shrink-0 place-items-center rounded-full border border-[color-mix(in_srgb,var(--ec-fg)_22%,transparent)] text-[var(--ec-fg-muted)]"
      >
        <UserIcon class="h-3 w-3" />
      </span>
      <span class="min-w-0 truncate text-xs text-[var(--ec-fg-muted)]">
        {{ session.loggedIn ? accountLabel : '登录' }}
      </span>
    </button>

    <button
      type="button"
      class="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[var(--ec-fg-muted)] hover:bg-[var(--ec-rail-active)] hover:text-[var(--ec-fg)]"
      title="设置"
      aria-label="设置"
      @click="ui.openSettings('general')"
    >
      <SettingsIcon class="h-4 w-4" />
    </button>

    <Teleport to="body">
      <div
        v-if="accountOpen"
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
          @click="accountOpen = false"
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

    <SettingsDialog
      :show="ui.settingsOpen"
      :initial-tab="ui.settingsTab"
      @update:show="ui.settingsOpen = $event"
    />
  </div>
</template>

<style scoped>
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

.account-trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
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
  display: block;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
