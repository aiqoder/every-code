<script setup lang="ts">
import { computed, ref } from 'vue'
import TodoRow from './TodoRow.vue'
import type { TodoGroup, TodoItem } from '@shared/todo'

/**
 * 待办左栏：新建入口 + 分组清单。
 * 新建走弹窗（TodoCreateDialog），这里只留一个按钮，避免打断列表阅读。
 */
const props = defineProps<{
  groups: TodoGroup[]
  selectedId: string
  loading: boolean
  offline: boolean
}>()

const emit = defineEmits<{
  add: []
  select: [id: string]
  toggle: [item: TodoItem]
  remove: [item: TodoItem]
  handle: [item: TodoItem]
}>()

const completedOpen = ref(false)

/**
 * 空分组不占位置；「已完成」永远不进这组。
 * 它是列表末尾一个可折叠的入口，展开的内容必须挂在入口下面，
 * 以前把它混进 visibleGroups 里，展开后条目跑到了入口按钮上方。
 */
const visibleGroups = computed(() =>
  props.groups.filter((group) => group.key !== 'completed' && group.items.length > 0)
)
const completedGroup = computed(
  () => props.groups.find((group) => group.key === 'completed') || null
)
const openCount = computed(() =>
  props.groups.reduce((sum, group) => sum + group.items.filter((item) => !item.done).length, 0)
)
</script>

<template>
  <aside class="flex w-full min-w-0 flex-1 flex-col border-r border-[var(--ec-border)]">
    <div class="flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-3 py-2.5">
      <span class="min-w-0 flex-1 truncate text-xs text-[var(--ec-fg-muted)]">
        <span v-if="offline" class="text-[var(--ec-attention)]">离线 · 上次同步的数据</span>
        <span v-else-if="loading">同步中…</span>
        <span v-else>共 {{ openCount }} 条未完成</span>
      </span>
      <button
        type="button"
        class="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[var(--ec-accent)] px-2.5 text-xs font-medium text-[var(--ec-on-accent)] hover:brightness-110"
        @click="emit('add')"
      >
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        新建待办
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      <section v-for="group in visibleGroups" :key="group.key" class="mt-1">
        <div
          class="flex items-center gap-1.5 px-1 py-1 text-[10px] font-medium text-[var(--ec-fg-muted)]"
        >
          <span :class="group.key === 'overdue' ? 'text-[var(--ec-danger)]' : ''">{{
            group.label
          }}</span>
          <span class="opacity-70">{{ group.items.length }}</span>
        </div>
        <TodoRow
          v-for="item in group.items"
          :key="item.id"
          :item="item"
          :selected="item.id === selectedId"
          @select="emit('select', $event)"
          @toggle="emit('toggle', $event)"
          @remove="emit('remove', $event)"
          @handle="emit('handle', $event)"
        />
      </section>

      <button
        v-if="completedGroup && completedGroup.items.length > 0"
        type="button"
        class="mt-3 flex w-full items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
        :aria-expanded="completedOpen"
        @click="completedOpen = !completedOpen"
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          class="transition-transform"
          :class="completedOpen ? 'rotate-90' : ''"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
        已完成 {{ completedGroup.items.length }}
      </button>
      <section v-if="completedOpen && completedGroup" class="mt-1" aria-label="已完成">
        <TodoRow
          v-for="item in completedGroup.items"
          :key="item.id"
          :item="item"
          :selected="item.id === selectedId"
          @select="emit('select', $event)"
          @toggle="emit('toggle', $event)"
          @remove="emit('remove', $event)"
          @handle="emit('handle', $event)"
        />
      </section>
    </div>
  </aside>
</template>
