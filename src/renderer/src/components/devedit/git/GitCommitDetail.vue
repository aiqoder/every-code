<script setup lang="ts">
import { computed } from 'vue'
import type { GitCommitDetail } from '@shared/git'
import FileIcon from '../FileIcon.vue'

/**
 * 提交详情：标题、作者时间、正文、改动文件清单。
 * 放在中栏，选中一条提交即可看全，不用在长列表里往下翻。
 */
const props = defineProps<{ detail: GitCommitDetail }>()

const emit = defineEmits<{
  revert: [oid: string]
  'copy-hash': [oid: string]
  close: []
}>()

const files = computed(() => props.detail.files || [])

function nameOf(rel: string): string {
  const parts = rel.split('/')
  return parts[parts.length - 1] || rel
}

function dirOf(rel: string): string {
  const parts = rel.split('/')
  return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
}
</script>

<template>
  <section class="flex min-h-0 flex-col">
    <header class="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-3">
      <code
        class="shrink-0 rounded bg-[var(--ec-canvas-inset)] px-1.5 py-0.5 font-mono text-[11px]"
      >
        {{ (detail.oid || '').slice(0, 7) }}
      </code>
      <span class="min-w-0 flex-1 truncate text-xs font-medium" :title="detail.summary">
        {{ detail.summary }}
      </span>
      <span class="shrink-0 text-[11px] text-[var(--ec-success,#30a46c)]"
        >+{{ detail.additions }}</span
      >
      <span class="shrink-0 text-[11px] text-[var(--ec-danger,#e5484d)]"
        >−{{ detail.deletions }}</span
      >
      <button
        type="button"
        class="rounded px-1.5 py-0.5 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
        @click="emit('close')"
      >
        关闭
      </button>
    </header>

    <div class="shrink-0 border-b border-[var(--ec-border)] px-3 py-2">
      <div class="flex items-center gap-2 text-[11px] text-[var(--ec-fg-muted)]">
        <span>{{ detail.author }}</span>
        <span>·</span>
        <span>{{ new Date(detail.authorTime || 0).toLocaleString() }}</span>
        <span class="flex-1" />
        <button
          type="button"
          class="rounded px-1 hover:text-[var(--ec-accent)]"
          @click="emit('copy-hash', detail.oid || '')"
        >
          复制哈希
        </button>
      </div>
      <p
        v-if="detail.body && detail.body !== detail.summary"
        class="mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--ec-fg-muted)]"
      >
        {{ detail.body }}
      </p>
    </div>

    <div class="min-h-0 flex-1 overflow-auto">
      <div class="flex items-center gap-2 px-3 py-1.5 text-[11px] text-[var(--ec-fg-muted)]">
        <span>{{ files.length }} 个文件</span>
        <span class="flex-1" />
        <button
          type="button"
          class="rounded px-1.5 py-0.5 hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-attention,#f5a524)]"
          @click="emit('revert', detail.oid || '')"
        >
          反向提交（revert）
        </button>
      </div>
      <ul>
        <li
          v-for="file in files"
          :key="`${file.status}-${file.rel}`"
          class="flex items-center gap-2 px-3 py-1 text-[11px] hover:bg-[var(--ec-canvas-inset)]"
        >
          <span class="w-3 shrink-0 font-mono text-[var(--ec-fg-muted)]">{{ file.status }}</span>
          <FileIcon :name="nameOf(file.rel)" :size="13" />
          <span class="min-w-0 flex-1 truncate" :title="file.rel">
            {{ nameOf(file.rel) }}
            <span v-if="dirOf(file.rel)" class="ml-1 text-[var(--ec-fg-muted)]">{{
              dirOf(file.rel)
            }}</span>
          </span>
          <span class="shrink-0 text-[var(--ec-fg-muted)]">
            <span class="text-[var(--ec-success,#30a46c)]">+{{ file.additions }}</span>
            <span class="text-[var(--ec-danger,#e5484d)]"> −{{ file.deletions }}</span>
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>
