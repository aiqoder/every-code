<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeWorkspaceId } from '@/api/workspaces'
import ChatIcon from '@/components/icons/ChatIcon.vue'
import ClockIcon from '@/components/icons/ClockIcon.vue'

/**
 * 空间内的图标导航：只负责对话和任务的切换，与目录栏并列显示。
 * 返回主窗口、智能体、设置由顶部页签负责。
 */
const props = defineProps<{
  /** 当前所在页面，用于高亮和避免重复跳转。 */
  active: 'chat' | 'schedules'
  /** 是否存在分组；未分组作用域下不提供任务入口。 */
  hasGroup?: boolean
}>()

const route = useRoute()
const router = useRouter()

const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))

const items = [
  { id: 'chat', label: '对话', icon: ChatIcon },
  { id: 'schedules', label: '任务', icon: ClockIcon }
] as const

/** 任务必须归属某个分组；未分组时禁用任务入口。 */
function disabled(target: 'chat' | 'schedules'): boolean {
  return target === 'schedules' && !props.hasGroup
}

/** 跳转时始终带上当前分组，切页签不丢归属。 */
function open(target: 'chat' | 'schedules'): void {
  if (props.active === target || disabled(target)) return
  const query = workspaceId.value ? { workspaceId: String(workspaceId.value) } : {}
  void router.push({ name: target, query })
}
</script>

<template>
  <nav
    class="flex w-11 shrink-0 flex-col items-center gap-2 border-r border-[var(--ec-border)] bg-[var(--ec-rail)] py-3"
    aria-label="导航"
  >
    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="rail-item flex h-9 w-9 items-center justify-center rounded-[8px] disabled:cursor-not-allowed disabled:opacity-35"
      :class="active === item.id ? 'is-active' : ''"
      :aria-current="active === item.id ? 'page' : undefined"
      :aria-label="item.label"
      :title="disabled(item.id) ? '未分组目录不支持任务' : item.label"
      :disabled="disabled(item.id)"
      @click="open(item.id)"
    >
      <component :is="item.icon" class="h-[18px] w-[18px] shrink-0" />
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
  background: var(--ec-rail-active);
  color: var(--ec-accent);
}

/* 亮色主题下图标栏是浅灰，选中块用纯白才立得起来 */
html[data-theme='github-light'] .rail-item.is-active {
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(17, 17, 19, 0.08);
}

.rail-item:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: 2px;
}
</style>
