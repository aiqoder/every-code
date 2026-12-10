<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { EditorContextBlock, EditorOpenTarget } from '@shared/editor'
import CodeEditorPanel from '@/components/devedit/CodeEditorPanel.vue'
import SearchLineIcon from '@/components/icons/SearchLineIcon.vue'

/**
 * 侧边「工作区文件」：编辑器 + 右侧文件树。
 *
 * 直接复用开发浮窗里的 CodeEditorPanel，只是把文件树换到右边、补上搜索框和
 * 面包屑；编辑、保存、预览、搜索、引用到对话等能力全部沿用，避免两套编辑器。
 */
const props = defineProps<{
  dir: string
  /** 窄面板可以先隐藏文件树，编辑器全宽；面包屑上的按钮可随时展开 */
  showTree?: boolean
  /** 文件树贴哪边：详情面板里靠右（贴整个面板右缘），主区域编辑器页签靠左 */
  treeSide?: 'left' | 'right'
}>()

const emit = defineEmits<{
  /** 选中代码段 → ChatView 合并进输入框 */
  'add-context': [blocks: EditorContextBlock[]]
}>()

const editorRef = ref<InstanceType<typeof CodeEditorPanel> | null>(null)
const searchOpen = ref(false)
const searchMode = ref<'file' | 'content'>('file')
const searchQuery = ref('')
const searchInput = ref<HTMLInputElement | null>(null)

watch(searchOpen, (open) => {
  if (open) void nextTick(() => searchInput.value?.focus())
})

function openSearch(mode: 'file' | 'content'): void {
  searchMode.value = mode
  searchOpen.value = true
}

function closeSearch(): void {
  searchOpen.value = false
  searchQuery.value = ''
}

function onSearch(mode: 'file' | 'content' | 'close'): void {
  if (mode === 'close') closeSearch()
  else openSearch(mode)
}

function onQuickOpen(rel: string, line?: number): void {
  closeSearch()
  void editorRef.value?.openFile(rel, line ? { line, column: 1 } : undefined)
}

function onSearchKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeSearch()
    return
  }
  editorRef.value?.quickKey(event)
}

defineExpose({
  openFile: (rel: string, target?: EditorOpenTarget) => editorRef.value?.openFile(rel, target),
  hasDirty: () => !!editorRef.value?.hasDirty(),
  focusEditor: () => editorRef.value?.focusEditor()
})
</script>

<template>
  <div class="relative flex h-full min-h-0 w-full flex-col">
    <!-- 搜索栏：文件 / 内容两种模式，结果由 CodeEditorPanel 里的 FileQuickOpen 渲染 -->
    <div
      v-if="searchOpen"
      class="flex h-10 shrink-0 items-center gap-1.5 border-b border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-2"
    >
      <label
        class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas)] px-2"
      >
        <SearchLineIcon width="12" height="12" class="shrink-0 text-[var(--ec-fg-muted)]" />
        <input
          ref="searchInput"
          v-model="searchQuery"
          class="min-w-0 flex-1 bg-transparent text-xs text-[var(--ec-fg)] outline-none placeholder:text-[var(--ec-fg-muted)]"
          :placeholder="searchMode === 'content' ? '搜索内容…' : '按文件名搜索…'"
          spellcheck="false"
          @keydown="onSearchKey"
        />
      </label>
      <div class="flex shrink-0 items-center rounded-md bg-[var(--ec-canvas-inset)] p-0.5">
        <button
          type="button"
          class="rounded px-1.5 py-0.5 text-[11px] transition-colors"
          :class="
            searchMode === 'file'
              ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent,#fff)]'
              : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          title="搜文件名（⌘/Ctrl+P）"
          @click="searchMode = 'file'"
        >
          文件
        </button>
        <button
          type="button"
          class="rounded px-1.5 py-0.5 text-[11px] transition-colors"
          :class="
            searchMode === 'content'
              ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent,#fff)]'
              : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          title="搜内容（⌘/Ctrl+⇧+F）"
          @click="searchMode = 'content'"
        >
          内容
        </button>
      </div>
      <button
        type="button"
        class="shrink-0 rounded px-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
        title="关闭搜索（Esc）"
        @click="closeSearch"
      >
        Esc
      </button>
    </div>

    <div class="relative min-h-0 flex-1">
      <CodeEditorPanel
        ref="editorRef"
        :dir="props.dir"
        :tree-side="props.treeSide ?? 'right'"
        :show-tree="props.showTree !== false"
        :search-open="searchOpen"
        :search-query="searchQuery"
        :search-mode="searchMode"
        @add-context="emit('add-context', $event)"
        @search="onSearch"
        @quick-open="onQuickOpen"
      />
    </div>
  </div>
</template>
