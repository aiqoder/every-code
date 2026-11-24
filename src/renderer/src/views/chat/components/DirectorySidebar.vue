<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Conversation } from '@/api/conversations'
import { folderLabel, relativeDayLabel } from '@/lib/workspaceLabel'
import FolderIcon from './icons/FolderIcon.vue'
import FolderPlusIcon from './icons/FolderPlusIcon.vue'
import EditIcon from './icons/EditIcon.vue'
import TrashIcon from './icons/TrashIcon.vue'

const props = defineProps<{
  /** 当前空间内的会话，用于统计每个目录的会话数 */
  conversations: Conversation[]
  /** 空间下的本机目录（归属由空间决定，目录只是空间里的分组） */
  directories: string[]
  /** 当前选中的目录 */
  workspace: string
  /** 系统默认目录路径，显示为「默认目录」 */
  defaultWorkspace?: string
  /** 用户自定义的目录名称，key 为目录路径 */
  workspaceNames?: Record<string, string>
}>()

const emit = defineEmits<{
  select: [path: string]
  /** 双击目录（图标或名称）：在系统文件管理器中打开源文件夹 */
  open: [path: string]
  /** 编辑该目录（改名，不切换当前目录） */
  edit: [path: string]
  /** 打开文件夹选择器，把目录加入空间 */
  addDirectory: []
  /** 把拖入的文件夹加入空间 */
  addFolder: [path: string]
  /** 从空间移除目录（不删本机文件） */
  dropDirectory: [path: string]
}>()

/**
 * 目录是空间内的分组：空间下的所有目录都要列出，即使还没有会话。
 * 有会话但没登记过的目录也一并显示，方便用户直接进入或移出空间。
 */
const groups = computed(() => {
  const fallback = (props.defaultWorkspace || '').trim()
  const keyOf = (value: string): string => (value || '').trim() || fallback
  const order: string[] = []
  const buckets = new Map<string, Conversation[]>()
  const ensure = (key: string): void => {
    if (!key || buckets.has(key)) return
    buckets.set(key, [])
    order.push(key)
  }
  for (const path of props.directories) ensure(keyOf(path))
  for (const item of props.conversations) {
    const key = keyOf(item.workspace)
    ensure(key)
    buckets.get(key)?.push(item)
  }
  // 当前选中的目录始终可见，避免刚切换时列表闪空。
  ensure(keyOf(props.workspace))
  const sorted = fallback ? [fallback, ...order.filter((key) => key !== fallback)] : order.slice()
  return sorted.map((key) => ({
    path: key,
    label: folderLabel(key, fallback, (props.workspaceNames || {})[key] || ''),
    count: buckets.get(key)?.length || 0,
    /** 默认目录名称固定，不能编辑。 */
    editable: Boolean(key) && key !== fallback
  }))
})

/** 双击目录：在系统文件管理器中打开源文件夹（没有真实路径的兜底行不响应）。 */
function onOpenFolder(path: string): void {
  const target = (path || '').trim()
  if (!target) return
  emit('open', target)
}

function lastUsed(path: string): string {
  const fallback = (props.defaultWorkspace || '').trim()
  const target = path.trim() || fallback
  const list = props.conversations.filter(
    (item) => ((item.workspace || '').trim() || fallback) === target
  )
  if (!list.length) return ''
  const latest = list.reduce((acc, item) => {
    const time = item.updatedAt || item.createdAt || ''
    return time > acc ? time : acc
  }, '')
  return relativeDayLabel(latest)
}

const activePath = computed(() => props.workspace.trim())
const dragging = ref(false)

function onDragOver(event: DragEvent): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  dragging.value = true
}

function onDragLeave(event: DragEvent): void {
  const next = event.relatedTarget as Node | null
  if (next && (event.currentTarget as HTMLElement).contains(next)) return
  dragging.value = false
}

/** 拖入文件夹：直接把它加入当前空间。 */
function onDrop(event: DragEvent): void {
  event.preventDefault()
  dragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (!file || !window.api?.files) return
  const path = window.api.files.pathForFile(file)
  if (path) emit('addFolder', path)
}
</script>

<template>
  <aside class="ec-list flex w-[196px] shrink-0 flex-col border-r border-[var(--ec-border)]">
    <header class="window-drag flex h-12 shrink-0 items-center gap-2 px-3.5">
      <h1 class="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">目录</h1>
      <button
        type="button"
        title="添加目录"
        aria-label="添加目录"
        class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
        @click="emit('addDirectory')"
      >
        <FolderPlusIcon class="h-4 w-4" />
      </button>
    </header>

    <nav
      class="min-h-0 flex-1 overflow-auto px-2 pb-2"
      :class="dragging ? 'drop-active' : ''"
      aria-label="空间目录"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <p v-if="groups.length === 0" class="px-2 py-2 text-xs text-[var(--ec-fg-muted)]">
        这个空间还没有目录
      </p>
      <div
        v-for="group in groups"
        :key="group.path || '__none__'"
        class="group/folder mb-0.5 flex items-center gap-0.5 rounded-md"
        :class="
          activePath === group.path
            ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]'
            : 'hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]'
        "
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pr-2 pl-2 text-left"
          :class="
            activePath === group.path
              ? 'text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] group-hover/folder:text-[var(--ec-fg)]'
          "
          :aria-current="activePath === group.path ? 'page' : undefined"
          :title="group.path || '默认目录'"
          @click="emit('select', group.path)"
          @dblclick="onOpenFolder(group.path)"
        >
          <FolderIcon class="h-3.5 w-3.5 shrink-0" :title="group.path ? '双击打开源文件夹' : ''" />
          <span class="min-w-0 flex-1">
            <span
              class="block truncate text-sm"
              :class="activePath === group.path ? 'font-medium' : ''"
            >
              {{ group.label }}
            </span>
            <span class="block truncate text-[11px] text-[var(--ec-fg-muted)]">
              {{ group.count }} 个会话<template v-if="lastUsed(group.path)">
                · {{ lastUsed(group.path) }}</template
              >
            </span>
          </span>
        </button>
        <button
          v-if="group.editable"
          type="button"
          title="编辑目录"
          aria-label="编辑目录"
          class="hidden h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] group-hover/folder:grid hover:text-[var(--ec-fg)]"
          @click="emit('edit', group.path)"
        >
          <EditIcon class="h-3.5 w-3.5" />
        </button>
        <button
          v-if="group.path"
          type="button"
          title="从空间移除"
          aria-label="从空间移除"
          class="mr-1 hidden h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] group-hover/folder:grid hover:text-[var(--ec-danger)]"
          @click="emit('dropDirectory', group.path)"
        >
          <TrashIcon class="h-3.5 w-3.5" />
        </button>
      </div>
      <p v-if="dragging" class="drop-hint">松开即可把文件夹加入空间</p>
    </nav>
  </aside>
</template>

<style scoped>
nav.drop-active {
  outline: 1px dashed var(--ec-accent);
  outline-offset: -4px;
  border-radius: var(--radius-sm);
}

.drop-hint {
  margin: 6px 4px;
  padding: 6px;
  border: 1px dashed color-mix(in srgb, var(--ec-accent) 55%, transparent);
  border-radius: var(--radius-sm);
  color: var(--ec-fg-muted);
  font-size: 11px;
  text-align: center;
}
</style>
