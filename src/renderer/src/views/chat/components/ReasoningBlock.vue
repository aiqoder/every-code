<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

const props = defineProps<{
  content: string
  live: boolean
}>()

const open = ref(true)
const bodyRef = ref<HTMLDivElement | null>(null)

/** 思考过程是边写边看的：新内容进来时把视口跟到最底部。 */
function stickToBottom(): void {
  const el = bodyRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
}

watch(
  () => props.content,
  () => void nextTick(stickToBottom)
)

watch(open, (value) => {
  if (value) void nextTick(stickToBottom)
})

function onToggle(event: Event): void {
  const el = event.currentTarget
  if (!(el instanceof HTMLDetailsElement)) return
  open.value = el.open
  if (el.open) void nextTick(stickToBottom)
}
</script>

<template>
  <!-- 思考过程只在生成期间展示，思考完成（开始输出正文或本轮结束）后整块隐藏 -->
  <details
    v-if="live"
    class="ec-skin-inset mb-2 rounded-lg border border-[var(--ec-border)]"
    :open="open"
    @toggle="onToggle"
  >
    <summary
      class="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-xs text-[var(--ec-fg-muted)] select-none hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)] hover:text-[var(--ec-fg)] [&::-webkit-details-marker]:hidden"
    >
      <span
        class="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--ec-accent)]"
      />
      <span>思考中…</span>
    </summary>
    <div
      ref="bodyRef"
      class="max-h-40 overflow-y-auto px-3 pb-2 text-xs leading-5 whitespace-pre-wrap text-[var(--ec-fg-muted)] select-text [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {{ content }}
    </div>
  </details>
</template>
