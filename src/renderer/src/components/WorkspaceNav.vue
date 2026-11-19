<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeWorkspaceId } from '@/api/workspaces'
import ChatIcon from '@/views/chat/components/icons/ChatIcon.vue'
import ClockIcon from '@/views/chat/components/icons/ClockIcon.vue'

/**
 * 空间内的图标导航：只负责对话和任务的切换，与目录栏并列显示。
 * 返回主窗口、智能体、设置由顶部页签负责。
 */
const props = defineProps<{
  /** 当前所在页面，用于高亮和避免重复跳转。 */
  active: 'chat' | 'schedules'
}>()

const route = useRoute()
const router = useRouter()

const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))

const items = [
  { id: 'chat', label: '对话', icon: ChatIcon },
  { id: 'schedules', label: '任务', icon: ClockIcon }
] as const

/** 跳转时始终带上当前空间，切页签不丢归属。 */
function open(target: 'chat' | 'schedules'): void {
  if (props.active === target) return
  const query = workspaceId.value ? { workspaceId: String(workspaceId.value) } : {}
  void router.push({ name: target, query })
}
</script>

<template>
  <nav
    class="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-[var(--ec-border)] bg-[var(--ec-rail)] px-1.5 py-2"
    aria-label="空间导航"
  >
    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="rail-item flex w-full flex-col items-center gap-1 rounded-lg px-1 py-2 text-[10px] leading-none"
      :class="active === item.id ? 'is-active' : ''"
      :aria-current="active === item.id ? 'page' : undefined"
      :aria-label="item.label"
      :title="item.label"
      @click="open(item.id)"
    >
      <component :is="item.icon" class="h-[18px] w-[18px] shrink-0" />
      <span>{{ item.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.rail-item {
  border: 0;
  background: transparent;
  color: var(--ec-fg-muted);
  font: inherit;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

.rail-item:hover {
  background: color-mix(in srgb, var(--ec-fg) 8%, transparent);
  color: var(--ec-fg);
}

.rail-item.is-active {
  background: color-mix(in srgb, var(--ec-accent) 14%, transparent);
  color: var(--ec-accent);
  font-weight: 600;
}

.rail-item:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: 2px;
}
</style>
