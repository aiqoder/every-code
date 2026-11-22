<script setup lang="ts">
import { ref, watch } from 'vue'
import type { EditorContextBlock, EditorOpenTarget } from '@shared/editor'
import CodeEditorPanel from './CodeEditorPanel.vue'

/**
 * 开发浮窗：会话顶部「代码编辑器」入口打开。
 * 居中悬浮对话框观感：四周留白 + 圆角 + 投影 + 半透明遮罩。
 * 关闭浮窗前有未保存修改会二次确认。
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
}>()

const editorRef = ref<InstanceType<typeof CodeEditorPanel> | null>(null)
/** 打开时间：从输入框点引用时浮窗是按下鼠标就弹出的，避免那一下的 click 立刻把遮罩关掉。 */
let openedAt = 0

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
    }
  }
)

/** 选中区域 → 引用条；浮窗不关，方便继续挑下一段 */
function onAddContext(blocks: EditorContextBlock[]): void {
  emit('add-context', blocks)
}

defineExpose({
  openFile: (rel: string, target?: EditorOpenTarget) => editorRef.value?.openFile(rel, target),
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
          class="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--ec-border)] px-4"
        >
          <span class="flex min-w-0 items-center gap-2 text-sm font-semibold">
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
            class="rounded-md bg-[var(--ec-canvas-inset)] px-2 py-0.5 text-xs text-[var(--ec-fg-muted)]"
          >
            代码编辑器
          </span>
          <span class="flex-1" />
          <span class="hidden text-xs text-[var(--ec-fg-muted)] lg:inline">
            Esc 关闭 · 编辑器内 ⌘/Ctrl+S 保存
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
          <div class="relative min-w-0 flex-1">
            <CodeEditorPanel ref="editorRef" :dir="dir" @add-context="onAddContext" />
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
