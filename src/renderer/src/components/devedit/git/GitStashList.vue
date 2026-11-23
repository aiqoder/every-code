<script setup lang="ts">
import type { GitStashEntry } from '@shared/git'

/**
 * 储藏面板：保存当前改动、逐条 apply/pop/drop。
 * 默认包含未跟踪文件，避免新文件被漏掉。
 */
defineProps<{
  entries: GitStashEntry[]
  busy?: boolean
  hasChanges?: boolean
}>()

const emit = defineEmits<{
  save: [message: string]
  apply: [index: number]
  pop: [index: number]
  drop: [index: number]
}>()

function onSave(event: Event): void {
  const input = event.target as HTMLInputElement | null
  const message = input?.value.trim() || ''
  emit('save', message)
  if (input) input.value = ''
}

function relative(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <div class="flex items-center gap-1.5 border-b border-[var(--ec-border)] px-3 py-2">
      <input
        class="min-w-0 flex-1 rounded-md border border-[var(--ec-border)] bg-[var(--ec-canvas-inset)] px-2 py-1 text-[11px] outline-none placeholder:text-[var(--ec-fg-muted)] focus:border-[var(--ec-accent)]"
        placeholder="储藏当前改动（可写说明）"
        :disabled="busy || !hasChanges"
        @keydown.enter.prevent="onSave($event)"
      />
      <button
        type="button"
        class="shrink-0 rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] disabled:opacity-40 hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
        :disabled="busy || !hasChanges"
        @click="onSave($event)"
      >
        储藏
      </button>
    </div>

    <p v-if="!entries.length" class="px-3 py-6 text-center text-[11px] text-[var(--ec-fg-muted)]">
      {{
        hasChanges
          ? '还没有储藏记录。上面的输入框写一句说明（可留空），回车即可储藏当前改动。'
          : '还没有储藏记录。工作区干净时没有可储藏的内容，先在「变更」里改点东西。'
      }}
    </p>

    <ul class="min-h-0 flex-1 overflow-auto">
      <!-- 每条储藏三行：说明 / 元信息 / 操作按钮，窄栏里也不会挤成竖排字 -->
      <li
        v-for="entry in entries"
        :key="entry.ref"
        class="border-b border-[var(--ec-border)] px-2.5 py-2 hover:bg-[var(--ec-canvas-inset)]"
      >
        <p
          class="line-clamp-2 break-all text-xs leading-snug text-[var(--ec-fg)]"
          :title="entry.message"
        >
          {{ entry.message }}
        </p>

        <div
          class="mt-1 flex items-center gap-1.5 overflow-hidden text-[10px] text-[var(--ec-fg-muted)]"
        >
          <code class="shrink-0 whitespace-nowrap font-mono">{{ entry.ref }}</code>
          <span class="shrink-0 whitespace-nowrap">{{ relative(entry.time) }}</span>
          <span v-if="entry.branch" class="min-w-0 flex-1 truncate" :title="entry.branch">
            · {{ entry.branch }}
          </span>
          <span v-else class="flex-1" />
        </div>

        <div class="mt-1.5 flex items-center gap-1">
          <button
            type="button"
            class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-0.5 text-[10px] text-[var(--ec-fg-muted)] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)] disabled:opacity-40"
            title="写回工作区，保留这条记录"
            :disabled="busy"
            @click="emit('apply', entry.index)"
          >
            应用
          </button>
          <button
            type="button"
            class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-0.5 text-[10px] text-[var(--ec-fg-muted)] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)] disabled:opacity-40"
            title="写回工作区并删除这条记录"
            :disabled="busy"
            @click="emit('pop', entry.index)"
          >
            弹出
          </button>
          <button
            type="button"
            class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-0.5 text-[10px] text-[var(--ec-fg-muted)] hover:border-[color-mix(in_srgb,var(--ec-danger)_45%,transparent)] hover:text-[var(--ec-danger,#e5484d)] disabled:opacity-40"
            title="只删除这条储藏记录，不动工作区"
            :disabled="busy"
            @click="emit('drop', entry.index)"
          >
            删除
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>
