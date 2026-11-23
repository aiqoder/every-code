<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import UiMenu from '@/components/ui/UiMenu.vue'
import WorkspaceIcon from '@/components/WorkspaceIcon.vue'
import type { MenuOption } from '@/components/ui/types'
import { routeWorkspaceId } from '@/api/workspaces'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useWorkspaceTabsStore } from '@/stores/workspaceTabsStore'

/**
 * 对话页里的项目切换：会话列表顶部的项目名按钮。
 * 顶部页签藏在窗口最上面，聊到一半想换个项目就得先挪鼠标到最顶上；
 * 这里把「当前项目 + 其它项目 + 回主窗口」收进一个小下拉，切换就是一次跳转。
 * 正在跑的会话由运行中心托管，切走不会被中断。
 */
const spaces = useWorkspaceStore()
const tabs = useWorkspaceTabsStore()
const route = useRoute()
const router = useRouter()

const currentId = computed(() => routeWorkspaceId(route.query.workspaceId))
const current = computed(() => spaces.items.find((item) => item.id === currentId.value))

const options = computed<MenuOption[]>(() => [
  ...spaces.items
    .filter((item) => !item.archived)
    .map((item) => ({
      key: item.id,
      label: item.name || `工作空间 #${item.id}`
    })),
  { key: 'home', label: '返回主窗口' }
])

function choose(key: string | number): void {
  if (key === 'home') {
    void router.push({ name: 'home' })
    return
  }
  const id = Number(key)
  if (!Number.isSafeInteger(id) || id <= 0 || id === currentId.value) return
  // 打开过的项目记进顶部页签，回来还能一键切。
  tabs.open(id)
  void router.push({ name: 'chat', query: { workspaceId: String(id) } })
}
</script>

<template>
  <UiMenu :options="options" @select="choose">
    <button
      type="button"
      class="flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-2 text-xs text-[var(--ec-fg)] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
      title="切换项目"
      aria-label="切换项目"
    >
      <WorkspaceIcon :icon="current?.icon" class="h-3.5 w-3.5 shrink-0" />
      <span class="min-w-0 truncate">{{ current?.name || '选择项目' }}</span>
      <svg
        class="h-3 w-3 shrink-0 text-[var(--ec-fg-muted)]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>
  </UiMenu>
</template>
