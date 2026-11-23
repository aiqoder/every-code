<script setup lang="ts">
import { computed } from 'vue'
import {
  formatDue,
  formatDueAbsolute,
  isOverdue,
  isRepeat,
  repeatLabel,
  todoTitleFromNote,
  type TodoItem
} from '@shared/todo'

/** 待办清单里的一行：勾选、正文首行、到期/重复标记、去处理与删除。 */
const props = defineProps<{
  item: TodoItem
  selected: boolean
}>()

const emit = defineEmits<{
  select: [id: string]
  toggle: [item: TodoItem]
  remove: [item: TodoItem]
  handle: [item: TodoItem]
}>()

const overdue = computed(() => isOverdue(props.item))
const dueText = computed(() => formatDue(props.item.dueAt))
const repeatText = computed(() => (isRepeat(props.item) ? repeatLabel(props.item.repeat) : ''))
const showHandle = computed(() => !props.item.done)
/** 没有独立标题字段，列表显示正文首行。 */
const lead = computed(() => todoTitleFromNote(props.item.note))
</script>

<template>
  <div
    class="group flex cursor-pointer items-start gap-2 border-l-2 py-1.5 pl-2 pr-1 text-xs transition-colors"
    :class="[
      selected ? 'bg-[var(--ec-canvas-subtle)]' : 'hover:bg-[var(--ec-canvas-inset)]',
      overdue ? 'border-[var(--ec-danger)]' : 'border-transparent'
    ]"
    @click="emit('select', item.id)"
  >
    <button
      type="button"
      class="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border"
      :class="
        item.done
          ? 'border-[var(--ec-fg-muted)] text-[var(--ec-fg-muted)]'
          : 'border-[var(--ec-field-border)] hover:border-[var(--ec-accent)]'
      "
      :title="item.done ? '标记为未完成' : '标记完成'"
      @click.stop="emit('toggle', item)"
    >
      <svg
        v-if="item.done"
        width="10"
        height="10"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="3"
      >
        <path d="M5 12l4.5 4.5L19 7" />
      </svg>
    </button>

    <div class="min-w-0 flex-1">
      <p
        class="truncate leading-5"
        :class="item.done ? 'text-[var(--ec-fg-muted)] line-through' : 'text-[var(--ec-fg)]'"
        :title="lead"
      >
        {{ lead }}
      </p>
      <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
        <span
          v-if="item.dueAt"
          class="rounded px-1 py-[1px]"
          :class="
            overdue
              ? 'bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] text-[var(--ec-danger)]'
              : 'text-[var(--ec-fg-muted)]'
          "
          :title="formatDueAbsolute(item.dueAt)"
        >
          {{ dueText }}
        </span>
        <span v-if="repeatText" class="flex items-center gap-0.5 text-[var(--ec-fg-muted)]">
          <svg
            width="9"
            height="9"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
          >
            <path d="M4 9a8 8 0 0 1 14-4M20 15a8 8 0 0 1-14 4" />
            <path d="M18 3v4h-4M6 21v-4h4" />
          </svg>
          {{ repeatText }}
        </span>
        <span v-if="item.sentAt" class="text-[var(--ec-fg-muted)]">已带入对话</span>
      </div>
    </div>

    <div
      class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100"
    >
      <button
        v-if="showHandle"
        type="button"
        class="flex h-6 items-center rounded-md px-1.5 text-[10px] font-medium text-[var(--ec-accent)] hover:bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)]"
        title="把这条待办带进对话输入框"
        @click.stop="emit('handle', item)"
      >
        去处理
      </button>
      <button
        type="button"
        class="flex h-6 w-6 items-center justify-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] hover:text-[var(--ec-danger)]"
        title="删除待办"
        @click.stop="emit('remove', item)"
      >
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14" />
        </svg>
      </button>
    </div>
  </div>
</template>
