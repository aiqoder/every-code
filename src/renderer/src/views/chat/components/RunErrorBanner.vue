<script setup lang="ts">
import { ref } from 'vue'

/**
 * 发送失败浮窗：压在输入框上方，带复制与反馈。
 *
 * 为什么不复用顶部轻提示：一条「服务端报错」用户往往要看清楚、要复制给开发、
 * 还要能原样重发。轻提示 3 秒消失，且没有可操作入口。
 */
const props = withDefaults(
  defineProps<{
    /** 错误原文（服务端返回的文案） */
    text: string
    /** 发送前的原文，用于提示「已回填」 */
    prompt?: string
    /** 是否已经把原文回填到输入框 */
    restored?: boolean
    /** 反馈提交状态：由上层控制，组件只负责展示 */
    feedbackState?: 'idle' | 'sending' | 'sent' | 'failed'
    /** 反馈失败的提示 */
    feedbackError?: string
  }>(),
  {
    prompt: '',
    restored: false,
    feedbackState: 'idle',
    feedbackError: ''
  }
)

const emit = defineEmits<{
  close: []
  feedback: []
}>()

const copied = ref(false)

async function copy(): Promise<void> {
  const text = props.text || ''
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    window.setTimeout(() => (copied.value = false), 1600)
  } catch {
    // Electron 在部分环境禁用了 clipboard API：退回到隐藏 textarea 方案。
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    document.body.removeChild(area)
    copied.value = true
    window.setTimeout(() => (copied.value = false), 1600)
  }
}
</script>

<template>
  <div class="px-4 pb-2">
    <div
      class="error-banner mx-auto flex max-w-3xl flex-col gap-2 rounded-xl px-3.5 py-2.5"
      role="alert"
      aria-live="assertive"
    >
      <div class="flex items-start gap-2">
        <span class="mt-[2px] shrink-0 text-[var(--ec-danger)]">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5M12 16.2v.1" stroke-linecap="round" />
          </svg>
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span class="text-xs font-semibold text-[var(--ec-fg)]">发送失败</span>
            <span v-if="restored" class="text-[11px] text-[var(--ec-fg-muted)]">
              消息已回填到输入框，改好可直接重发
            </span>
          </div>
          <p
            class="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words text-xs leading-[1.55] text-[var(--ec-fg)]"
          >
            {{ text }}
          </p>
          <p v-if="feedbackState === 'failed'" class="mt-1 text-[11px] text-[var(--ec-danger)]">
            反馈没提交成功{{ feedbackError ? `：${feedbackError}` : '，请稍后再试' }}
          </p>
        </div>
        <button
          type="button"
          class="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
          title="关闭"
          aria-label="关闭"
          @click="emit('close')"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
          >
            <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" stroke-linecap="round" />
          </svg>
        </button>
      </div>
      <div class="flex items-center justify-end gap-2">
        <button type="button" class="error-banner-action" @click="copy">
          {{ copied ? '已复制' : '复制错误' }}
        </button>
        <button
          type="button"
          class="error-banner-action primary"
          :disabled="feedbackState === 'sending' || feedbackState === 'sent'"
          @click="emit('feedback')"
        >
          {{
            feedbackState === 'sending'
              ? '提交中…'
              : feedbackState === 'sent'
                ? '已提交反馈'
                : '反馈问题'
          }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.error-banner {
  border: 1px solid color-mix(in srgb, var(--ec-danger) 42%, var(--ec-border));
  background: color-mix(in srgb, var(--ec-danger) 10%, var(--ec-canvas-subtle));
  box-shadow: 0 10px 24px -18px rgba(0, 0, 0, 0.55);
}

.error-banner-action {
  border: 1px solid color-mix(in srgb, var(--ec-danger) 40%, var(--ec-border));
  border-radius: var(--radius-sm);
  padding: 3px 10px;
  background: transparent;
  color: var(--ec-danger);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  transition:
    background 0.12s,
    opacity 0.12s;
}

.error-banner-action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ec-danger) 14%, transparent);
}

.error-banner-action.primary {
  background: color-mix(in srgb, var(--ec-danger) 16%, transparent);
}

.error-banner-action:disabled {
  cursor: default;
  opacity: 0.6;
}
</style>
