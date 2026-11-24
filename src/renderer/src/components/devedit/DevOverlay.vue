<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { EditorContextBlock, EditorOpenTarget } from '@shared/editor'
import type { TodoRef } from '@shared/todo'
import CodeEditorPanel from './CodeEditorPanel.vue'
import GitPanel from './git/GitPanel.vue'
import DevRail from './DevRail.vue'
import TodoView from '@/components/todo/TodoView.vue'
import { useTodoStore } from '@/stores/todoStore'

/**
 * 开发浮窗：会话顶部「代码编辑器」入口打开。
 * 居中悬浮对话框观感：四周留白 + 圆角 + 投影 + 半透明遮罩。
 * 关闭浮窗前有未保存修改会二次确认。
 * 顶部可在「代码 / Git」之间切换，两者共用同一个工作目录。
 */
const props = defineProps<{
  show: boolean
  dir: string
  dirLabel: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  /** 编辑器选中区域「添加到对话」：写入 ChatView 的引用条 */
  'add-context': [blocks: EditorContextBlock[]]
  /** 待办「去处理」：交给 ChatView 填进输入框 */
  'fill-chat': [{ text: string; refs: TodoRef[]; itemId: string }]
}>()

const editorRef = ref<InstanceType<typeof CodeEditorPanel> | null>(null)
/** 打开时间：从输入框点引用时浮窗是按下鼠标就弹出的，避免那一下的 click 立刻把遮罩关掉。 */
let openedAt = 0

const todoStore = useTodoStore()

type ViewKey = 'editor' | 'git' | 'todo'
const VIEW_KEY = 'everybuddy.devOverlay.view'
const savedView = localStorage.getItem(VIEW_KEY)
/** 当前视图：编辑器 / Git / 待办。 */
const view = ref<ViewKey>(savedView === 'git' || savedView === 'todo' ? savedView : 'editor')
const todoRef = ref<InstanceType<typeof TodoView> | null>(null)

watch(view, (next) => {
  localStorage.setItem(VIEW_KEY, next)
})

const viewLabel = computed(() => {
  if (view.value === 'git') return 'Git'
  if (view.value === 'todo') return '待办'
  return '代码编辑器'
})

const SEARCH_MODE_KEY = 'everybuddy.devOverlay.searchMode'
const searchModes = [
  { value: 'file' as const, label: '文件', title: '按文件名搜索（⌘P）' },
  { value: 'content' as const, label: '内容', title: '在工作区搜索内容（⌘⇧F）' }
]

/** 顶栏搜索态：输入框就在顶栏里，结果面板由编辑器出。 */
const searching = ref(false)
const searchQuery = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
/** 默认沿用上一次选中的模式，存在本地，重开应用也记得。 */
const searchMode = ref<'file' | 'content'>(
  (localStorage.getItem(SEARCH_MODE_KEY) as 'file' | 'content' | null) === 'content'
    ? 'content'
    : 'file'
)

/** 点击顶部搜索栏：变成可输入的搜索框并聚焦。 */
function openSearch(mode?: 'file' | 'content'): void {
  view.value = 'editor'
  if (mode) searchMode.value = mode
  searching.value = true
  void nextTick(() => searchInput.value?.focus())
}

function setSearchMode(mode: 'file' | 'content'): void {
  searchMode.value = mode
  localStorage.setItem(SEARCH_MODE_KEY, mode)
  void nextTick(() => searchInput.value?.focus())
}

function closeSearch(): void {
  searching.value = false
  searchQuery.value = ''
}

/** 方向键 / Enter / Esc 交给结果面板处理；Esc 同时收起顶栏搜索。 */
function onSearchKey(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeSearch()
    return
  }
  editorRef.value?.quickKey(event)
}

/** 编辑器里的 ⌘P / ⌘⇧F 请求打开顶栏搜索；结果面板也能请求收起。 */
function onSearchRequest(mode: 'file' | 'content' | 'close'): void {
  if (mode === 'close') closeSearch()
  else openSearch(mode)
}

function onQuickPick(rel: string, line?: number): void {
  closeSearch()
  void editorRef.value?.openFile(rel, line ? { line } : undefined)
}

function hasDirty(): boolean {
  return !!editorRef.value?.hasDirty()
}

function close(): void {
  if (hasDirty()) {
    const ok = window.confirm('编辑器里有未保存的修改，确定关闭浮窗？')
    if (!ok) return
  }
  emit('update:show', false)
}

/** 遮罩空白处关闭；刚打开的 250ms 内忽略，防止点引用那一下的残余点击把浮窗关掉。 */
function closeByBackdrop(): void {
  if (performance.now() - openedAt < 250) return
  close()
}

function onKey(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape' || !props.show || ev.defaultPrevented) return
  close()
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      openedAt = performance.now()
      window.addEventListener('keydown', onKey)
    } else {
      window.removeEventListener('keydown', onKey)
      closeSearch()
    }
  }
)

/** 切到 Git / 待办时收起搜索，避免顶栏输入框悬在那儿。 */
watch(view, (next) => {
  if (next !== 'editor') closeSearch()
})

/** 选中区域 → 引用条；浮窗不关，方便继续挑下一段 */
function onAddContext(blocks: EditorContextBlock[]): void {
  emit('add-context', blocks)
}

defineExpose({
  openFile: (rel: string, target?: EditorOpenTarget) => editorRef.value?.openFile(rel, target),
  /** 外部（如对话框 /git、/edit）直接切到对应视图。 */
  openView: (target: ViewKey): void => {
    searching.value = false
    view.value = target
    if (target === 'editor') void nextTick(() => editorRef.value?.focusEditor())
  },
  /** 系统通知点进来：切到待办并选中对应条目。 */
  openTodo: (id?: string): void => {
    searching.value = false
    view.value = 'todo'
    if (id) void nextTick(() => todoRef.value?.select(id))
  },
  hasDirty,
  focusEditor: () => editorRef.value?.focusEditor()
})
</script>

<template>
  <Teleport to="body">
    <!-- 遮罩：点空白处关闭 -->
    <div
      v-if="show"
      class="window-no-drag fixed inset-0 z-[90] bg-[var(--ec-overlay)]"
      @click.self="closeByBackdrop"
    >
      <!-- 浮窗本体：四周留白、圆角、投影 -->
      <div
        class="absolute inset-3 flex flex-col overflow-hidden rounded-2xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] text-[var(--ec-fg)] shadow-2xl md:inset-6"
      >
        <header
          class="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-4"
        >
          <span class="flex min-w-0 max-w-[42%] items-center gap-2 text-sm font-semibold">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--ec-attention)"
              stroke-width="2"
            >
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
            <span class="truncate">{{ dirLabel }}</span>
          </span>
          <span
            class="hidden shrink-0 rounded-md bg-[var(--ec-canvas-inset)] px-2 py-0.5 text-xs text-[var(--ec-fg-muted)] sm:inline"
          >
            {{ viewLabel }}
          </span>

          <!-- 顶部中间：搜索栏，点一下就地变成输入框；只在代码视图出现 -->
          <div v-if="view === 'editor'" class="flex min-w-0 flex-1 justify-center px-2">
            <div
              class="flex h-7 w-full max-w-[340px] items-center rounded-lg border px-1 text-xs transition-colors"
              :class="
                searching
                  ? 'border-[var(--ec-accent)] bg-[var(--ec-canvas)]'
                  : 'border-[var(--ec-border)] bg-[var(--ec-canvas-inset)]'
              "
            >
              <template v-if="searching">
                <span
                  class="flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--ec-canvas-inset)] p-0.5"
                >
                  <button
                    v-for="mode in searchModes"
                    :key="mode.value"
                    type="button"
                    class="rounded px-1.5 py-0.5 text-[11px] transition-colors"
                    :class="
                      searchMode === mode.value
                        ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent,#fff)]'
                        : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
                    "
                    :title="mode.title"
                    @click="setSearchMode(mode.value)"
                  >
                    {{ mode.label }}
                  </button>
                </span>
                <input
                  ref="searchInput"
                  v-model="searchQuery"
                  class="min-w-0 flex-1 bg-transparent px-1.5 text-xs text-[var(--ec-fg)] outline-none placeholder:text-[var(--ec-fg-muted)]"
                  :placeholder="searchMode === 'content' ? '搜索内容…' : '按文件名搜索…'"
                  spellcheck="false"
                  @keydown="onSearchKey"
                />
                <button
                  type="button"
                  class="shrink-0 rounded px-1 text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                  title="收起搜索（Esc）"
                  @click="closeSearch"
                >
                  Esc
                </button>
              </template>
              <button
                v-else
                type="button"
                class="flex min-w-0 flex-1 items-center gap-2 px-1.5 text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                title="点击搜索文件或文件夹内容"
                @click="openSearch()"
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  class="shrink-0"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
                <span class="min-w-0 flex-1 truncate text-left">搜索文件名…</span>
                <kbd
                  class="shrink-0 rounded border border-[var(--ec-border)] px-1 py-0.5 text-[10px] text-[var(--ec-fg-muted)]"
                  >⌘P</kbd
                >
              </button>
            </div>
          </div>

          <span v-if="view !== 'editor'" class="min-w-0 flex-1" />
          <span class="hidden shrink-0 text-xs text-[var(--ec-fg-muted)] 2xl:inline">
            Esc 关闭 · ⌘/Ctrl+S 保存
          </span>
          <button
            type="button"
            class="flex h-8 items-center gap-1 rounded-lg px-2.5 text-sm text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            title="关闭浮窗，回到对话"
            @click="close"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
            返回对话
          </button>
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] hover:text-[var(--ec-danger)]"
            title="关闭（Esc）"
            @click="close"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div class="flex min-h-0 flex-1">
          <DevRail v-model:view="view" :badge="todoStore.badgeCount" />
          <div v-show="view === 'editor'" class="relative min-w-0 flex-1">
            <CodeEditorPanel
              ref="editorRef"
              :dir="dir"
              :search-open="searching"
              :search-query="searchQuery"
              :search-mode="searchMode"
              @add-context="onAddContext"
              @search="onSearchRequest"
              @quick-open="onQuickPick"
            />
          </div>
          <GitPanel v-if="view === 'git'" :dir="dir" class="min-w-0 flex-1" />
          <div v-if="view === 'todo'" class="relative min-w-0 flex-1">
            <TodoView ref="todoRef" :dir="dir" @fill="emit('fill-chat', $event)" />
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
