<script setup lang="ts">
import type { GitCommit } from '@shared/git'

/**
 * 历史列表。
 * 列表只取一页，滚动到底由父组件追加 skip 拉下一页；
 * 选中某条后的详情由父组件渲染在中栏（见 GitCommitDetail）。
 */
defineProps<{
  commits: GitCommit[]
  hasMore: boolean
  loading?: boolean
  /** 正在查看的提交哈希。 */
  selectedOid?: string
}>()

const emit = defineEmits<{
  select: [oid: string]
  'load-more': []
}>()

function relative(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`
  return new Date(ts).toLocaleDateString()
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <ul class="min-h-0 flex-1 overflow-auto">
      <li
        v-for="commit in commits"
        :key="commit.oid"
        class="cursor-pointer border-b border-[var(--ec-border)] px-3 py-2 hover:bg-[var(--ec-canvas-inset)]"
        :class="selectedOid === commit.oid ? 'bg-[var(--ec-canvas-inset)]' : ''"
        @click="emit('select', commit.oid)"
      >
        <div class="flex items-center gap-2">
          <span class="min-w-0 flex-1 truncate text-xs font-medium" :title="commit.summary">
            {{ commit.summary || '(无提交说明)' }}
          </span>
          <span
            v-if="commit.merge"
            class="shrink-0 rounded bg-[var(--ec-canvas)] px-1 text-[10px] text-[var(--ec-fg-muted)]"
          >
            merge
          </span>
          <code class="shrink-0 font-mono text-[10px] text-[var(--ec-fg-muted)]">{{
            commit.oid.slice(0, 7)
          }}</code>
        </div>
        <div class="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--ec-fg-muted)]">
          <span class="truncate">{{ commit.author }}</span>
          <span>·</span>
          <span class="shrink-0">{{ relative(commit.authorTime) }}</span>
        </div>
      </li>
    </ul>

    <div v-if="hasMore" class="border-t border-[var(--ec-border)] p-2">
      <button
        type="button"
        class="w-full rounded-md py-1 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
        :disabled="loading"
        @click="emit('load-more')"
      >
        {{ loading ? '加载中…' : '加载更多' }}
      </button>
    </div>
  </div>
</template>
