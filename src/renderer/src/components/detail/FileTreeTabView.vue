<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import ChevronRightLineIcon from '@/components/icons/ChevronRightLineIcon.vue'
import RefreshCwIcon from '@/components/icons/RefreshCwIcon.vue'
import FileIcon from '@/components/devedit/FileIcon.vue'
import { fileService } from '@/lib/fileService'
import type { EditorDirEntry } from '@shared/editor'

/**
 * 文件夹标签：懒加载的文件树，只读浏览。
 *
 * 点文件不在这里打开，而是 emit 给面板转 ChatView 走现有的编辑器浮窗
 * （DevOverlay.openFile），复用已经成熟的编辑/预览能力，不另造一套。
 *
 * 展开状态按目录记在内存里：同一个标签在面板里收起重开能接着展开，
 * 跨重启不保留——文件树是随手看的，没必要写盘。
 */
const props = defineProps<{
  /** 工作目录 */
  dir: string
}>()

const emit = defineEmits<{ 'open-file': [rel: string] }>()

interface Row {
  entry: EditorDirEntry
  depth: number
}

/** 每个目录一份树：dir → { root, children, expanded }，切目录再切回来不用重拉。 */
interface TreeState {
  root: EditorDirEntry[]
  children: Record<string, EditorDirEntry[]>
  expanded: Set<string>
}
const trees = new Map<string, TreeState>()
const root = ref<EditorDirEntry[]>([])
const children = ref<Record<string, EditorDirEntry[]>>({})
const expanded = ref<Set<string>>(new Set())
const loading = ref(false)
const errorText = ref('')

const flatRows = computed<Row[]>(() => {
  const rows: Row[] = []
  const walk = (entries: EditorDirEntry[], depth: number): void => {
    for (const entry of entries) {
      rows.push({ entry, depth })
      if (entry.dir && expanded.value.has(entry.rel)) {
        walk(children.value[entry.rel] || [], depth + 1)
      }
    }
  }
  walk(root.value, 0)
  return rows
})

function snapshot(): void {
  if (!props.dir) return
  trees.set(props.dir, {
    root: root.value,
    children: children.value,
    expanded: expanded.value
  })
}

function restore(): void {
  const state = props.dir ? trees.get(props.dir) : null
  root.value = state?.root ?? []
  children.value = state?.children ?? {}
  expanded.value = state?.expanded ?? new Set()
}

async function loadDir(rel: string): Promise<EditorDirEntry[]> {
  try {
    return await fileService.listDir(props.dir, rel)
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : String(err)
    return []
  }
}

async function loadRoot(): Promise<void> {
  if (!props.dir) {
    root.value = []
    return
  }
  if (root.value.length) return
  loading.value = true
  errorText.value = ''
  root.value = await loadDir('')
  loading.value = false
  snapshot()
}

async function refresh(): Promise<void> {
  if (!props.dir) return
  loading.value = true
  errorText.value = ''
  const openDirs = Array.from(expanded.value)
  root.value = await loadDir('')
  // 重新拉一层打开着的子目录，其余等用户再展开时懒加载
  const nextChildren: Record<string, EditorDirEntry[]> = {}
  for (const rel of openDirs) nextChildren[rel] = await loadDir(rel)
  children.value = nextChildren
  loading.value = false
  snapshot()
}

async function toggleDir(entry: EditorDirEntry): Promise<void> {
  if (expanded.value.has(entry.rel)) {
    const next = new Set(expanded.value)
    next.delete(entry.rel)
    expanded.value = next
    snapshot()
    return
  }
  if (!children.value[entry.rel]) {
    children.value = { ...children.value, [entry.rel]: await loadDir(entry.rel) }
  }
  expanded.value = new Set(expanded.value).add(entry.rel)
  snapshot()
}

function onRowClick(row: Row): void {
  if (row.entry.dir) void toggleDir(row.entry)
  else emit('open-file', row.entry.rel)
}

watch(
  () => props.dir,
  () => {
    restore()
    if (!root.value.length) void loadRoot()
  }
)

onMounted(() => {
  restore()
  void loadRoot()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--ec-border)] px-2">
      <span
        class="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--ec-fg-muted)]"
        :title="dir"
      >
        {{ dir ? dir.split('/').pop() || dir : '未选择目录' }}
      </span>
      <button
        type="button"
        class="flex h-6 w-6 items-center justify-center rounded text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
        title="刷新文件树"
        aria-label="刷新文件树"
        :disabled="!dir"
        @click="refresh"
      >
        <RefreshCwIcon width="13" height="13" />
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto py-1">
      <p v-if="!dir" class="px-3 py-4 text-xs text-[var(--ec-fg-muted)]">请先选择工作目录</p>
      <p
        v-else-if="loading && !flatRows.length"
        class="px-3 py-4 text-xs text-[var(--ec-fg-muted)]"
      >
        加载中…
      </p>
      <p v-else-if="errorText" class="px-3 py-4 text-xs text-[var(--ec-danger)]">{{ errorText }}</p>
      <p v-else-if="!flatRows.length" class="px-3 py-4 text-xs text-[var(--ec-fg-muted)]">
        目录是空的
      </p>
      <button
        v-for="row in flatRows"
        :key="row.entry.rel"
        type="button"
        class="flex w-full items-center gap-1.5 py-[3px] pr-2 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
        :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
        :title="row.entry.rel"
        @click="onRowClick(row)"
      >
        <ChevronRightLineIcon
          v-if="row.entry.dir"
          width="12"
          height="12"
          class="shrink-0 text-[var(--ec-fg-muted)] transition-transform"
          :class="expanded.has(row.entry.rel) ? 'rotate-90' : ''"
        />
        <span v-else class="w-3 shrink-0" />
        <FileIcon
          :name="row.entry.name"
          :dir="row.entry.dir"
          :open="expanded.has(row.entry.rel)"
          :size="13"
          class="shrink-0"
        />
        <span class="truncate">{{ row.entry.name }}</span>
      </button>
    </div>
  </div>
</template>
