<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import { useTodoStore } from '@/stores/todoStore'
import { pollTodoNow } from '@/lib/todoReminder'
import type { TodoItem, TodoRef } from '@shared/todo'
import { formatDue, isRepeat, todoTitleFromNote } from '@shared/todo'
import TodoListPane from './TodoListPane.vue'
import TodoDetailPane from './TodoDetailPane.vue'
import TodoCreateDialog from './TodoCreateDialog.vue'

/**
 * 整屏待办视图：左侧清单 + 右侧详情，中间可拖动分隔线。
 * 所有写操作走 store（服务端为准），这里是交互编排：选中、完成撤销、删除确认、去处理。
 */
const props = defineProps<{ dir: string }>()

const emit = defineEmits<{
  /** 去处理：交给 ChatView 填进输入框，不在本组件里发请求 */
  fill: [{ text: string; refs: TodoRef[]; itemId: string }]
}>()

const store = useTodoStore()
const message = useMessage()
const dialog = useDialog()

const selectedId = ref('')
const createOpen = ref(false)
const creating = ref(false)
const listWidth = ref(336)
let dragging = false
let dragStartX = 0
let dragStartWidth = 336

const selected = computed(() => store.items.find((item) => item.id === selectedId.value) || null)

/** 待办按分组展开后的线性顺序，键盘上下切换用。 */
const flatItems = computed(() => store.groups.flatMap((group) => group.items))

const undo = ref<{ item: TodoItem; prevDueAt: string | null } | null>(null)
let undoTimer: ReturnType<typeof setTimeout> | null = null

onMounted(() => {
  void store.load()
  pollTodoNow()
})

onBeforeUnmount(() => {
  if (undoTimer) clearTimeout(undoTimer)
  endDrag()
})

/** 外部（通知点击、新建）选中某条。 */
function select(id: string): void {
  selectedId.value = id
}
defineExpose({ select })

watch(
  () => store.items,
  (items) => {
    if (selectedId.value && !items.some((item) => item.id === selectedId.value)) {
      selectedId.value = ''
    }
  },
  { deep: false }
)

async function onCreate(input: {
  note: string
  dueAt: string | null
  remindBefore: number
  repeat: TodoItem['repeat']
  priority: TodoItem['priority']
}): Promise<void> {
  if (creating.value) return
  creating.value = true
  try {
    const item = await store.create({ ...input, workspace: props.dir || '' })
    selectedId.value = item.id
    createOpen.value = false
    message.success('已创建')
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    creating.value = false
  }
}

function toPatch(patch: Partial<TodoItem>): Record<string, unknown> {
  const allowed = [
    'note',
    'dueAt',
    'remindBefore',
    'repeat',
    'priority',
    'refs',
    'done',
    'sentAt',
    'lastDoneAt'
  ] as const
  const out: Record<string, unknown> = {}
  for (const key of allowed) {
    if (patch[key] !== undefined) out[key] = patch[key]
  }
  return out
}

async function onPatch(patch: Partial<TodoItem>): Promise<void> {
  if (!selected.value) return
  try {
    await store.patch(selected.value.id, toPatch(patch) as never)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
    await store.load(true)
  }
}

function armUndo(item: TodoItem): void {
  undo.value = { item, prevDueAt: item.dueAt }
  if (undoTimer) clearTimeout(undoTimer)
  undoTimer = setTimeout(() => {
    undo.value = null
    undoTimer = null
  }, 6000)
}

async function onUndo(): Promise<void> {
  const target = undo.value
  if (!target) return
  undo.value = null
  if (undoTimer) clearTimeout(undoTimer)
  try {
    await store.patch(target.item.id, {
      done: false,
      dueAt: target.prevDueAt,
      lastDoneAt: target.item.lastDoneAt
    })
    message.success('已撤销')
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

async function onToggle(item: TodoItem): Promise<void> {
  const wasDone = item.done
  try {
    const next = await store.toggleDone(item)
    armUndo(item)
    if (!wasDone && isRepeat(item)) {
      message.info(`已进入下一次：${formatDue(next.dueAt)}`)
    } else {
      message.success(wasDone ? '已标记为未完成' : '已完成')
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

function onRemove(item: TodoItem): void {
  dialog.warning({
    title: '删除待办',
    content: `「${todoTitleFromNote(item.note)}」将从服务端删除，确定吗？`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      try {
        await store.remove([item.id])
        message.success('已删除')
      } catch (err) {
        message.error(err instanceof Error ? err.message : String(err))
      }
    }
  })
}

function onFill(item: TodoItem): void {
  emit('fill', {
    text: store.promptOf(item),
    refs: item.refs,
    itemId: item.id
  })
  void store.markSent(item)
}

function onSelect(id: string): void {
  selectedId.value = id
}

function moveSelection(delta: number): void {
  if (flatItems.value.length === 0) return
  const index = flatItems.value.findIndex((item) => item.id === selectedId.value)
  const nextIndex = index < 0 ? 0 : Math.min(flatItems.value.length - 1, Math.max(0, index + delta))
  selectedId.value = flatItems.value[nextIndex].id
}

function onKeydown(event: KeyboardEvent): void {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
    if (event.key === 'Escape') (event.target as HTMLElement).blur()
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveSelection(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveSelection(-1)
    return
  }
  if ((event.key === ' ' || event.key === 'Space') && selected.value) {
    event.preventDefault()
    void onToggle(selected.value)
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && selected.value) {
    event.preventDefault()
    onFill(selected.value)
  }
}

function startDrag(event: MouseEvent): void {
  if (event.button !== 0) return
  dragging = true
  dragStartX = event.clientX
  dragStartWidth = listWidth.value
  window.addEventListener('mousemove', onDrag)
  window.addEventListener('mouseup', endDrag)
  document.body.style.userSelect = 'none'
  document.body.style.cursor = 'col-resize'
  event.preventDefault()
}

function onDrag(event: MouseEvent): void {
  if (!dragging) return
  const next = dragStartWidth + (event.clientX - dragStartX)
  listWidth.value = Math.min(420, Math.max(260, next))
}

function endDrag(): void {
  if (!dragging) return
  dragging = false
  window.removeEventListener('mousemove', onDrag)
  window.removeEventListener('mouseup', endDrag)
  document.body.style.userSelect = ''
  document.body.style.cursor = ''
}
</script>

<template>
  <div class="absolute inset-0 flex bg-[var(--ec-canvas)]" tabindex="0" @keydown="onKeydown">
    <div class="flex min-h-0 shrink-0 flex-col" :style="{ width: `${listWidth}px` }">
      <TodoListPane
        :groups="store.groups"
        :selected-id="selectedId"
        :loading="store.loading"
        :offline="store.offline"
        @add="createOpen = true"
        @select="onSelect"
        @toggle="onToggle"
        @remove="onRemove"
        @handle="onFill"
      />
    </div>

    <div
      class="group relative w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-[var(--ec-accent)] active:bg-[var(--ec-accent)]"
      title="拖动调整宽度"
      @mousedown="startDrag"
    />

    <TodoDetailPane
      :item="selected"
      :saving="store.syncing"
      @patch="onPatch"
      @fill="onFill"
      @remove="onRemove"
    />

    <TodoCreateDialog
      :open="createOpen"
      :submitting="creating"
      @close="createOpen = false"
      @create="onCreate"
    />

    <div
      v-if="undo"
      class="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-3 py-2 text-xs shadow-xl"
    >
      <span class="text-[var(--ec-fg)]">
        {{ isRepeat(undo.item) ? '已进入下一次' : '已完成' }}：{{
          todoTitleFromNote(undo.item.note)
        }}
      </span>
      <button
        type="button"
        class="rounded-md bg-[var(--ec-accent)] px-2 py-1 text-[11px] font-medium text-[var(--ec-on-accent)]"
        @click="onUndo"
      >
        撤销
      </button>
    </div>
  </div>
</template>
