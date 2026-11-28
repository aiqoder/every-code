<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiField from '@/components/ui/UiField.vue'
import TodoRepeatPicker from './TodoRepeatPicker.vue'
import TodoMarkdownEditor from './TodoMarkdownEditor.vue'
import {
  EMPTY_REPEAT,
  TODO_DEFAULT_REMIND,
  fromTodoLocalInput,
  toTodoLocalInput,
  type RepeatRule,
  type TodoPriority
} from '@shared/todo'

/**
 * 新建待办弹窗：Markdown 正文 + 截止/提醒/重复/优先级。
 * 待办没有独立标题，正文就是全部内容。
 */
const props = defineProps<{
  open: boolean
  /** 新建期间禁用按钮，避免重复提交 */
  submitting: boolean
}>()

const emit = defineEmits<{
  close: []
  create: [
    {
      note: string
      dueAt: string | null
      remindBefore: number
      repeat: RepeatRule
      priority: TodoPriority
    }
  ]
}>()

const note = ref('')
const editorRef = ref<InstanceType<typeof TodoMarkdownEditor> | null>(null)
const dueAt = ref<string | null>(null)
const remindBefore = ref<number>(TODO_DEFAULT_REMIND)
const repeat = ref<RepeatRule>({ ...EMPTY_REPEAT, weekdays: [] })
const priority = ref<TodoPriority>('normal')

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

const canSubmit = computed(() => note.value.trim().length > 0 && !props.submitting)

/** 截止时间：原生 datetime-local 只认本地墙钟串，这里跟 ISO 互转。 */
const dueInput = computed(() => toTodoLocalInput(dueAt.value))

/** 只在提交（change）时写回：选到一半的日期值是空的，逐帧写回会把它清掉。 */
function onDueChange(event: Event): void {
  const value = event.target instanceof HTMLInputElement ? event.target.value : ''
  dueAt.value = fromTodoLocalInput(value)
}

function reset(): void {
  note.value = ''
  dueAt.value = null
  remindBefore.value = TODO_DEFAULT_REMIND
  repeat.value = { ...EMPTY_REPEAT, weekdays: [] }
  priority.value = 'normal'
}

function close(): void {
  if (props.submitting) return
  emit('close')
}

function submit(): void {
  if (!canSubmit.value) return
  emit('create', {
    note: note.value,
    dueAt: dueAt.value,
    remindBefore: remindBefore.value,
    repeat: repeat.value,
    priority: priority.value
  })
}

/** 父组件关闭时清空，下次打开是空表单。 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

/**
 * 打开时聚焦标题；关闭时清表单。
 * 用 watch 而不是父组件的 v-if 重建，避免 CodeMirror 反复销毁。
 */
watch(
  () => props.open,
  (open) => {
    if (open) {
      reset()
      void nextTick(() => editorRef.value?.focus())
    }
  }
)
</script>

<template>
  <div
    v-if="open"
    class="window-no-drag fixed inset-0 z-[95] flex items-center justify-center p-6"
    @click.self="close"
  >
    <div class="absolute inset-0 bg-[var(--ec-overlay)]" @click="close" />
    <div
      class="relative flex max-h-[80vh] w-[660px] max-w-full flex-col overflow-hidden rounded-2xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] text-[var(--ec-fg)] shadow-2xl"
    >
      <header
        class="flex h-11 shrink-0 items-center justify-between border-b border-[var(--ec-border)] px-4"
      >
        <span class="text-sm font-semibold">新建待办</span>
        <button
          type="button"
          class="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
          title="关闭（Esc）"
          @click="close"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <label class="mb-1 block text-[11px] text-[var(--ec-fg-muted)]">待办内容（Markdown）</label>
        <div
          class="h-[240px] overflow-hidden rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-canvas-subtle)] focus-within:border-[var(--ec-accent)]"
        >
          <TodoMarkdownEditor
            ref="editorRef"
            v-model="note"
            :autofocus="true"
            placeholder="写清楚要做什么：报错、复现步骤、期望结果…（支持 Markdown）"
            @submit="submit"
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
              @change="onDueChange"
            />
            <button
              v-if="dueAt"
              type="button"
              class="shrink-0 rounded-md px-1.5 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-danger)]"
              title="清除截止时间"
              @click="dueAt = null"
            >
              清除
            </button>
          </div>

          <span class="text-[11px] text-[var(--ec-fg-muted)]">提醒</span>
          <div class="w-[160px]">
            <UiSelect v-model="remindBefore" :options="remindOptions" size="small" />
          </div>

          <span class="text-[11px] text-[var(--ec-fg-muted)]">重复</span>
          <div class="min-w-0">
            <TodoRepeatPicker v-model="repeat" :due-at="dueAt" />
          </div>

          <span class="text-[11px] text-[var(--ec-fg-muted)]">优先级</span>
          <div class="flex items-center gap-1">
            <button
              v-for="level in priorities"
              :key="level.value"
              type="button"
              class="h-6 rounded-md px-2 text-[11px]"
              :class="
                priority === level.value
                  ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                  : 'bg-[var(--ec-canvas-inset)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
              "
              @click="priority = level.value"
            >
              {{ level.label }}
            </button>
          </div>
        </div>
      </div>

      <footer
        class="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--ec-border)] px-4 py-2.5"
      >
        <button
          type="button"
          class="h-7 rounded-lg px-3 text-xs text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
          @click="close"
        >
          取消
        </button>
        <button
          type="button"
          class="h-7 rounded-lg bg-[var(--ec-accent)] px-3.5 text-xs font-medium text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
          :disabled="!canSubmit"
          @click="submit"
        >
          {{ submitting ? '创建中…' : '创建' }}
        </button>
      </footer>
    </div>
  </div>
</template>
