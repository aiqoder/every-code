<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeWorkspaceId } from '@/api/workspaces'
import { readRailScope, writeRailScope } from '@/lib/railScope'
import AgentIcon from '@/components/icons/AgentIcon.vue'
import ChatIcon from '@/components/icons/ChatIcon.vue'

/**
 * 全局图标导航：对话 / 能力中心。
 * 目录与会话在旁边的侧栏里切换；账号和设置固定在侧栏底部。
 * 任务入口在对话页顶部的页签栏里（紧跟「对话」），不占这里的位置。
 * SSH 服务器维护不在这里：入口在详情面板的「新建页签」下拉里。
 */
const props = defineProps<{
  /** 当前所在分区，用于高亮和避免重复跳转；任务页不属于任何一级入口。 */
  active?: 'chat' | 'agents'
}>()

const route = useRoute()
const router = useRouter()

const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))

const items = [
  { id: 'chat', label: '对话', icon: ChatIcon },
  { id: 'agents', label: '能力中心', icon: AgentIcon }
] as const

/**
 * 能力中心不挂在某个分组下，来回切页签时分组会丢。
 * 进能力中心前把当前作用域记下来，切回来时照着还原。
 */
function scopeQuery(): { workspaceId?: string; ungrouped?: string } {
  if (workspaceId.value) return { workspaceId: String(workspaceId.value) }
  const saved = readRailScope()
  return saved ? { workspaceId: String(saved) } : { ungrouped: '1' }
}

function open(target: 'chat' | 'agents'): void {
  if (props.active === target) return
  if (target === 'agents') {
    writeRailScope(workspaceId.value ?? null)
    void router.push({ name: 'agents' })
    return
  }
  void router.push({ name: target, query: scopeQuery() })
}
</script>

<template>
  <nav class="flex w-11 shrink-0 flex-col items-center gap-2 py-3" aria-label="导航">
    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="rail-item flex h-9 w-9 items-center justify-center rounded-[8px] disabled:cursor-not-allowed disabled:opacity-35"
      :class="active === item.id ? 'is-active' : ''"
      :aria-current="active === item.id ? 'page' : undefined"
      :aria-label="item.label"
      :title="item.label"
      @click="open(item.id)"
    >
      <component :is="item.icon" class="rail-item__icon h-[18px] w-[18px] shrink-0" />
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

/* 区块: 图标栏导航按钮（对话 / 能力中心）· .rail-item
 * 图标平时给各自色相、选中时用主色，图标栏不再是一排灰块。 */
.rail-item__icon {
  transition: color 0.14s ease;
}

/* 对话：蓝；能力中心：紫。顺序与 items 顺序一致。
 * :where() 把选择器权重压回 0，下面的悬停 / 选中态才能覆盖色相。 */
.rail-item:where(:nth-child(1)) .rail-item__icon {
  color: var(--ec-icon-blue);
}

.rail-item:where(:nth-child(2)) .rail-item__icon {
  color: var(--ec-icon-violet);
}

.rail-item:hover .rail-item__icon,
.rail-item.is-active .rail-item__icon {
  color: var(--ec-accent);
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
