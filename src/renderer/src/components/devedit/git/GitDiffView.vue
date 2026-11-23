<script setup lang="ts">
import { computed, ref } from 'vue'
import type { GitDiffHunk, GitDiffResult } from '@shared/git'

/**
 * 单文件差异视图。
 *
 * 统一视图：左侧旧行号、中间新行号、右侧内容。行号空位用「·」占位，
 * 让增删行的对齐关系一眼可见。hunk 头单独成行，便于折叠。
 */
const props = defineProps<{
  diff: GitDiffResult | null
  /** 该文件是否还有未暂存改动（决定「暂存」按钮是否可用）。 */
  canStage: boolean
  loading?: boolean
  /** 当前展示的是否为暂存侧。 */
  staged: boolean
}>()

const emit = defineEmits<{
  stage: []
  unstage: []
  'toggle-side': []
}>()

const collapsed = ref<Set<number>>(new Set())

function toggleHunk(index: number): void {
  const next = new Set(collapsed.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  collapsed.value = next
}

const total = computed(() => {
  const diff = props.diff
  if (!diff) return { added: 0, deleted: 0 }
  return { added: diff.added, deleted: diff.deleted }
})

function lineClass(type: GitDiffHunk['lines'][number]['type']): string {
  if (type === 'add') return 'bg-[color-mix(in_srgb,var(--ec-success,#30a46c)_16%,transparent)]'
  if (type === 'del') return 'bg-[color-mix(in_srgb,var(--ec-danger,#e5484d)_16%,transparent)]'
  return ''
}

function signOf(type: GitDiffHunk['lines'][number]['type']): string {
  if (type === 'add') return '+'
  if (type === 'del') return '−'
  return ' '
}
</script>

<template>
  <section class="flex min-h-0 flex-col">
    <header class="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-3">
      <span class="min-w-0 flex-1 truncate font-mono text-xs" :title="diff?.rel">{{
        diff?.rel || ''
      }}</span>
      <span v-if="total.added" class="shrink-0 text-[11px] text-[var(--ec-success,#30a46c)]"
        >+{{ total.added }}</span
      >
      <span v-if="total.deleted" class="shrink-0 text-[11px] text-[var(--ec-danger,#e5484d)]"
        >−{{ total.deleted }}</span
      >
      <button
        type="button"
        class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
        @click="emit('toggle-side')"
      >
        {{ staged ? '看工作区' : '看已暂存' }}
      </button>
      <button
        v-if="!staged && canStage"
        type="button"
        class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
        @click="emit('stage')"
      >
        暂存此文件
      </button>
      <button
        v-else-if="staged"
        type="button"
        class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
        @click="emit('unstage')"
      >
        取消暂存
      </button>
    </header>

    <div
      v-if="loading"
      class="flex flex-1 items-center justify-center text-xs text-[var(--ec-fg-muted)]"
    >
      读取差异…
    </div>

    <div
      v-else-if="!diff"
      class="flex flex-1 items-center justify-center px-6 text-center text-xs text-[var(--ec-fg-muted)]"
    >
      左侧选择一个变更文件查看差异。
    </div>

    <div
      v-else-if="diff.error"
      class="m-3 rounded-lg border border-[color-mix(in_srgb,var(--ec-danger)_40%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger,#e5484d)]"
    >
      {{ diff.error }}
    </div>

    <div
      v-else-if="diff.binary"
      class="flex flex-1 items-center justify-center text-xs text-[var(--ec-fg-muted)]"
    >
      二进制文件，不展示行级差异。
    </div>

    <div
      v-else-if="!diff.hunks.length"
      class="flex flex-1 items-center justify-center text-xs text-[var(--ec-fg-muted)]"
    >
      没有差异内容。
    </div>

    <div v-else class="min-h-0 flex-1 overflow-auto font-mono text-[12px] leading-[1.55]">
      <div v-for="(hunk, index) in diff.hunks" :key="`${hunk.oldStart}-${hunk.newStart}-${index}`">
        <div
          class="sticky top-0 z-10 flex cursor-pointer items-center gap-2 border-y border-[var(--ec-border)] bg-[var(--ec-canvas)] px-3 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
          :title="collapsed.has(index) ? '展开这段' : '折叠这段'"
          @click="toggleHunk(index)"
        >
          <span class="text-[var(--ec-accent)]">{{ collapsed.has(index) ? '▸' : '▾' }}</span>
          <span>{{ hunk.header }}</span>
        </div>
        <template v-if="!collapsed.has(index)">
          <div
            v-for="(line, lineIndex) in hunk.lines"
            :key="`${index}-${lineIndex}`"
            class="flex items-start gap-0"
            :class="lineClass(line.type)"
          >
            <span
              class="w-10 shrink-0 select-none border-r border-[var(--ec-border)] pr-1 text-right text-[11px] text-[var(--ec-fg-muted)]"
            >
              {{ line.oldNo ?? '' }}
            </span>
            <span
              class="w-10 shrink-0 select-none border-r border-[var(--ec-border)] pr-1 text-right text-[11px] text-[var(--ec-fg-muted)]"
            >
              {{ line.newNo ?? '' }}
            </span>
            <span class="w-4 shrink-0 select-none text-center text-[var(--ec-fg-muted)]">{{
              signOf(line.type)
            }}</span>
            <span class="min-w-0 flex-1 whitespace-pre-wrap break-words pr-3">{{ line.text }}</span>
          </div>
        </template>
        <div v-else class="px-3 py-1 text-[11px] text-[var(--ec-fg-muted)]">
          已折叠 {{ hunk.lines.length }} 行
        </div>
      </div>
      <div v-if="diff.truncated" class="px-3 py-2 text-[11px] text-[var(--ec-fg-muted)]">
        差异过大，仅展示前一部分。
      </div>
    </div>
  </section>
</template>
