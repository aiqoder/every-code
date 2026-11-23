<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'

/**
 * 提交框：单个输入框，首行即标题，空行后可写正文（与 git 原始格式一致）。
 * 标题超过 50 字提示（社区惯例），不硬拦。
 */
const props = defineProps<{
  stagedCount: number
  busy?: boolean
  /** 正在根据改动生成提交说明。 */
  generating?: boolean
  hasCommit: boolean
  /** 上次提交的 hooks / git 原文输出。 */
  output?: string
  /** 提交失败时的原始错误。 */
  error?: string
}>()

const emit = defineEmits<{
  submit: [input: { message: string; amend: boolean; signoff: boolean }]
  /** 点击输入框尾部的生成按钮：交给上层收集改动并调用服务端 git 工程师。 */
  generate: []
}>()

const message = ref('')
const amend = ref(false)
const signoff = ref(false)
const boxRef = ref<HTMLTextAreaElement | null>(null)

/** 首行标题，用于长度提示。 */
const title = computed(() => (message.value.split('\n')[0] || '').trim())
const longTitle = computed(() => title.value.length > 50)
const canSubmit = computed(
  () => !!message.value.trim() && (props.stagedCount > 0 || amend.value || props.hasCommit)
)

/** 输入框随内容长高，最多约 6 行，超出内部滚动。 */
const MAX_HEIGHT = 120
function autoGrow(): void {
  const el = boxRef.value
  if (!el) return
  el.style.height = 'auto'
  const full = el.scrollHeight
  el.style.height = `${Math.min(full, MAX_HEIGHT)}px`
  // 只有内容真的超过上限才出现滚动条；否则高度取整的那 1px 会让滚动条常显。
  el.style.overflowY = full > MAX_HEIGHT + 1 ? 'auto' : 'hidden'
}
watch(message, () => void nextTick(autoGrow), { immediate: true })
onMounted(autoGrow)

function submit(): void {
  if (!canSubmit.value || props.busy) return
  emit('submit', { message: message.value.trim(), amend: amend.value, signoff: signoff.value })
}

function onKeydown(event: KeyboardEvent): void {
  // ⌘/Ctrl+Enter 直接提交；普通回车换行，便于补正文。
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    submit()
  }
}

/** 生成说明期间禁用按钮，避免并发请求把两次结果来回覆盖。 */
function requestGenerate(): void {
  if (props.generating || props.busy) return
  emit('generate')
}

defineExpose({
  clear(): void {
    message.value = ''
    amend.value = false
  },
  /** 回填上一条提交信息，amend 时省手打。 */
  fill(commitMessage: string): void {
    message.value = commitMessage.trim()
  },
  draft(): string {
    return message.value
  }
})
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="relative">
      <textarea
        ref="boxRef"
        v-model="message"
        rows="1"
        spellcheck="false"
        class="commit-input w-full resize-none overflow-y-hidden rounded-md border bg-[var(--ec-canvas-inset)] py-1.5 pl-2.5 pr-9 text-xs leading-5 text-[var(--ec-fg)] outline-none placeholder:text-[var(--ec-fg-muted)] focus:border-[var(--ec-accent)]"
        :class="longTitle ? 'border-[var(--ec-attention,#f5a524)]' : 'border-[var(--ec-border)]'"
        placeholder="提交信息（首行标题，另起一行写正文）"
        @keydown="onKeydown"
      />
      <!-- 尾部生成按钮：根据暂存/工作区改动让服务端 git 工程师写提交说明 -->
      <button
        type="button"
        class="absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center rounded text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas)] hover:text-[var(--ec-accent)] disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="generating || busy"
        :title="
          generating
            ? '正在根据改动生成提交说明…'
            : stagedCount
              ? '根据暂存区改动生成提交说明'
              : '根据全部未提交改动生成提交说明'
        "
        :aria-label="'生成提交说明'"
        @click="requestGenerate"
      >
        <svg
          v-if="generating"
          viewBox="0 0 24 24"
          class="h-3.5 w-3.5 animate-spin"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path d="M12 3a9 9 0 0 1 9 9" stroke-linecap="round" />
        </svg>
        <svg
          v-else
          viewBox="0 0 24 24"
          class="h-3.5 w-3.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
        >
          <path
            d="M11 3.5l1.7 4.8 4.8 1.7-4.8 1.7L11 16.5l-1.7-4.8L4.5 10l4.8-1.7z"
            stroke-linejoin="round"
          />
          <path d="M18 14.5l.9 2.6 2.6.9-2.6.9-.9 2.6-2.6-.9z" stroke-linejoin="round" />
        </svg>
      </button>
    </div>
    <div class="flex items-center gap-3 text-[11px] text-[var(--ec-fg-muted)]">
      <label class="flex cursor-pointer items-center gap-1">
        <input v-model="amend" type="checkbox" class="accent-[var(--ec-accent)]" />
        amend
      </label>
      <label class="flex cursor-pointer items-center gap-1">
        <input v-model="signoff" type="checkbox" class="accent-[var(--ec-accent)]" />
        sign-off
      </label>
      <span class="flex-1" />
      <span :class="longTitle ? 'text-[var(--ec-attention,#f5a524)]' : ''"
        >{{ title.length }}/50</span
      >
    </div>
    <button
      type="button"
      class="h-8 rounded-md bg-[var(--ec-accent)] text-xs font-medium text-[var(--ec-on-accent,#fff)] disabled:opacity-40"
      :disabled="!canSubmit || busy"
      @click="submit"
    >
      {{
        busy
          ? '提交中…'
          : amend
            ? '改写上一次提交'
            : `提交 ${stagedCount ? stagedCount + ' 个文件' : ''}`
      }}
    </button>
    <p class="text-[11px] text-[var(--ec-fg-muted)]">⌘/Ctrl+Enter 提交</p>

    <pre
      v-if="output"
      class="max-h-32 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--ec-canvas-inset)] p-2 text-[11px] text-[var(--ec-fg-muted)]"
      >{{ output }}</pre>
    <p
      v-if="error"
      class="whitespace-pre-wrap break-words rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_40%,transparent)] px-2 py-1.5 text-[11px] text-[var(--ec-danger,#e5484d)]"
    >
      {{ error }}
    </p>
  </div>
</template>

<style scoped>
/* 只有超过 6 行、内容真的溢出时才露出细滚动条 */
.commit-input::-webkit-scrollbar {
  width: 6px;
}
.commit-input::-webkit-scrollbar-thumb {
  border-radius: 3px;
  background: color-mix(in srgb, var(--ec-fg-muted) 45%, transparent);
}
.commit-input::-webkit-scrollbar-track {
  background: transparent;
}
</style>
