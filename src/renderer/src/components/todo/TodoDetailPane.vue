<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiField from '@/components/ui/UiField.vue'
import TodoRepeatPicker from './TodoRepeatPicker.vue'
import TodoMarkdownEditor from './TodoMarkdownEditor.vue'
import {
  formatDue,
  formatDueAbsolute,
  fromTodoLocalInput,
  isRepeat,
  nextOccurrence,
  repeatLabel,
  toTodoLocalInput,
  todoTitleFromNote,
  type TodoItem,
  type TodoPriority,
  type TodoRef
} from '@shared/todo'

/**
 * 右栏详情：改动即保存（文本 400ms 防抖，选择类控件立即提交）。
 * 不做保存按钮，也不弹编辑窗；正文是唯一需要防抖的文本字段。
 */
const props = defineProps<{
  item: TodoItem | null
  saving: boolean
}>()

const emit = defineEmits<{
  patch: [patch: Partial<TodoItem>]
  fill: [item: TodoItem]
  remove: [item: TodoItem]
}>()

const note = ref('')
let timer: ReturnType<typeof setTimeout> | null = null

watch(
  () => props.item?.id,
  () => {
    note.value = props.item?.note ?? ''
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

function queue(patch: Partial<TodoItem>): void {
  if (!props.item) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    if (props.item) emit('patch', patch)
  }, 400)
}

watch(note, (value) => {
  if (!props.item) return
  if (value === props.item.note) return
  queue({ note: value })
})

/** 列表/通知用的短标签，由正文首行现算，不单独存。 */
const lead = computed(() => todoTitleFromNote(props.item?.note ?? ''))

const remindOptions = [
  { label: '准时', value: 0 },
  { label: '提前 5 分钟', value: 5 },
  { label: '提前 15 分钟', value: 15 },
  { label: '提前 30 分钟', value: 30 },
  { label: '提前 1 小时', value: 60 },
  { label: '提前 1 天', value: 1440 },
  { label: '不提醒', value: -1 }
]

const priorities: Array<{ value: TodoPriority; label: string }> = [
  { value: 'low', label: '低' },
  { value: 'normal', label: '中' },
  { value: 'high', label: '高' }
]

const nextText = computed(() => {
  const item = props.item
  if (!item || !item.dueAt || !isRepeat(item)) return ''
  const from = new Date(item.dueAt)
  if (Number.isNaN(from.getTime())) return ''
  return formatDue(nextOccurrence(item.repeat, from, new Date()).toISOString())
})

const hasMeta = computed(() => {
  const item = props.item
  if (!item) return false
  return Boolean(item.createdAt || item.lastDoneAt || item.sentAt)
})

function patchDue(value: string | null): void {
  emit('patch', { dueAt: value })
}

/**
 * 截止时间用系统原生的 datetime-local（UiField 封装的通用时间选择），
 * 交互（月历、时分、键盘输入）全交给系统，这里只负责 ISO ↔ 本地墙钟的换算。
 */
const dueInput = computed(() => toTodoLocalInput(props.item?.dueAt ?? null))

/** 只在值提交（change）时写回：输入中途不完整会返回空串，逐帧写回会把用户选到一半的日期清掉。 */
function onDueChange(event: Event): void {
  const value = event.target instanceof HTMLInputElement ? event.target.value : ''
  patchDue(fromTodoLocalInput(value))
}

function patchRemind(value: number | string): void {
  emit('patch', { remindBefore: Number(value) })
}

function removeRef(index: number): void {
  if (!props.item) return
  const refs = props.item.refs.filter((_ref, i) => i !== index) as TodoRef[]
  emit('patch', { refs })
}

function refLabel(ref: TodoRef): string {
  return ref.line ? `${ref.rel}:${ref.line}` : ref.rel
}
</script>

<template>
  <section class="flex min-w-0 flex-1 flex-col">
    <div
      v-if="!item"
      class="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center"
    >
      <svg
        width="30"
        height="30"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        class="text-[var(--ec-fg-muted)]"
      >
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <path d="M8.5 12.5l2.5 2.5 4.5-5" />
      </svg>
      <p class="text-sm text-[var(--ec-fg-muted)]">选中左侧一条待办，在这里改详情</p>
    </div>

    <template v-else>
      <div class="flex shrink-0 items-start gap-2 border-b border-[var(--ec-border)] px-4 py-3">
        <div class="flex min-w-0 flex-1 flex-col gap-0.5 px-1 py-1">
          <span class="min-w-0 truncate text-sm font-semibold text-[var(--ec-fg)]">{{ lead }}</span>
          <span class="text-[10px] text-[var(--ec-fg-muted)]">内容即正文，列表按首行显示</span>
        </div>
        <span class="mt-1 shrink-0 text-[10px] text-[var(--ec-fg-muted)]">
          {{ saving ? '保存中…' : '已保存' }}
        </span>
        <button
          type="button"
          class="flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--ec-accent)] px-2.5 text-[11px] font-medium text-[var(--ec-on-accent)] hover:brightness-110"
          title="把待办带进对话输入框（⌘↵）"
          @click="emit('fill', item)"
        >
          <svg
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M5 12h13M12 5l7 7-7 7" />
          </svg>
          去处理
        </button>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <label class="mb-1 block text-[11px] text-[var(--ec-fg-muted)]">内容</label>
        <div
          class="h-[150px] overflow-hidden rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-canvas-subtle)] focus-within:border-[var(--ec-accent)]"
        >
          <TodoMarkdownEditor
            v-model="note"
            placeholder="写清要做什么：报错、复现步骤、期望结果…（Markdown）"
          />
        </div>

        <div class="mt-3 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-xs">
          <span class="text-[11px] text-[var(--ec-fg-muted)]">截止</span>
          <div class="flex min-w-0 items-center gap-1.5">
            <UiField
              class="min-w-0 flex-1"
              type="datetime-local"
              step="60"
              :model-value="dueInput"
              :title="item.dueAt ? formatDue(item.dueAt) : '无截止'"
              @change="onDueChange"
            />
            <button
              v-if="item.dueAt"
              type="button"
              class="shrink-0 rounded-md px-1.5 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-danger)]"
              title="清除截止时间"
              @click="patchDue(null)"
            >
              清除
            </button>
          </div>

          <span class="text-[11px] text-[var(--ec-fg-muted)]">提醒</span>
          <div class="w-[160px]">
            <UiSelect
              :model-value="item.remindBefore"
              :options="remindOptions"
              size="small"
              @update:model-value="patchRemind"
            />
          </div>

          <span class="text-[11px] text-[var(--ec-fg-muted)]">重复</span>
          <div class="flex min-w-0 items-center gap-2">
            <div class="min-w-0 flex-1">
              <TodoRepeatPicker
                :model-value="item.repeat"
                :due-at="item.dueAt"
                @update:model-value="emit('patch', { repeat: $event })"
              />
            </div>
            <span v-if="nextText" class="shrink-0 text-[10px] text-[var(--ec-fg-muted)]">
              下次 {{ nextText }}
            </span>
          </div>

          <span class="text-[11px] text-[var(--ec-fg-muted)]">优先级</span>
          <div class="flex items-center gap-1">
            <button
              v-for="level in priorities"
              :key="level.value"
              type="button"
              class="h-6 rounded-md px-2 text-[11px]"
              :class="
                item.priority === level.value
                  ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                  : 'bg-[var(--ec-canvas-inset)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
              "
              @click="emit('patch', { priority: level.value })"
            >
              {{ level.label }}
            </button>
          </div>

          <span class="text-[11px] text-[var(--ec-fg-muted)]">关联</span>
          <div class="flex min-w-0 flex-wrap items-center gap-1">
            <span
              v-for="(todoRef, index) in item.refs"
              :key="`${todoRef.rel}:${index}`"
              class="flex items-center gap-1 rounded-md bg-[var(--ec-canvas-inset)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ec-fg-muted)]"
            >
              {{ refLabel(todoRef) }}
              <button
                type="button"
                class="hover:text-[var(--ec-danger)]"
                title="移除这个关联"
                aria-label="移除这个关联"
                @click="removeRef(index)"
              >
                ×
              </button>
            </span>
            <span v-if="item.refs.length === 0" class="text-[10px] text-[var(--ec-fg-muted)]">
              可从编辑器右键「为此处建待办」带入（后续版本）
            </span>
          </div>
        </div>

        <div
          class="mt-4 rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-3 py-2 text-[10px] leading-5 text-[var(--ec-fg-muted)]"
        >
          <p v-if="item.dueAt">
            截止：{{ formatDueAbsolute(item.dueAt) }}（{{ formatDue(item.dueAt) }}）
          </p>
          <p v-if="isRepeat(item)">
            重复：{{ repeatLabel(item.repeat)
            }}<span v-if="item.lastDoneAt"> · 上次完成 {{ formatDue(item.lastDoneAt) }}</span>
          </p>
          <p v-if="item.workspace">关联目录：{{ item.workspace }}</p>
          <p v-if="item.sentAt">最近带入对话：{{ formatDueAbsolute(item.sentAt) }}</p>
          <p v-if="!hasMeta && !item.dueAt" class="opacity-70">还没有更多信息</p>
        </div>
      </div>

      <div
        class="flex shrink-0 items-center justify-between border-t border-[var(--ec-border)] px-4 py-2"
      >
        <button
          type="button"
          class="rounded-md px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
          @click="emit('patch', { done: !item.done })"
        >
          {{ item.done ? '标记为未完成' : '标记完成' }}
        </button>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-[11px] text-[var(--ec-danger)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)]"
          @click="emit('remove', item)"
        >
          删除
        </button>
      </div>
    </template>
  </section>
</template>
