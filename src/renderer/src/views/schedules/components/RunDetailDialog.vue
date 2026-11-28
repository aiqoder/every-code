<script setup lang="ts">
import { computed } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import MarkdownBody from '@/views/chat/components/MarkdownBody.vue'
import {
  failureHint,
  formatDateTime,
  formatDuration,
  runStatusLabel,
  type ScheduleRun
} from '@shared/schedule'

const props = defineProps<{
  show: boolean
  run: ScheduleRun | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  /** 跳转到这次运行对应的对话。 */
  'open-conversation': [run: ScheduleRun]
}>()

const hasConversation = computed(() => Boolean(props.run?.conversationId))

function statusClass(status: ScheduleRun['status']): string {
  if (status === 'failed') return 'text-[var(--ec-danger)]'
  if (status === 'success') return 'text-[var(--ec-success)]'
  if (status === 'waiting') return 'text-[var(--ec-attention)]'
  return 'text-[var(--ec-accent)]'
}

function openConversation(): void {
  if (!props.run || !props.run.conversationId) return
  emit('open-conversation', props.run)
  emit('update:show', false)
}
</script>

<template>
  <UiDialog
    :show="show && Boolean(run)"
    title="运行详情"
    width="32rem"
    @update:show="emit('update:show', $event)"
  >
    <dl v-if="run" class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      <dt class="text-[var(--ec-fg-muted)]">状态</dt>
      <dd :class="statusClass(run.status)">{{ runStatusLabel(run.status) }}</dd>
      <dt class="text-[var(--ec-fg-muted)]">任务</dt>
      <dd class="min-w-0 break-words">{{ run.taskName || '未命名任务' }}</dd>
      <dt class="text-[var(--ec-fg-muted)]">智能体</dt>
      <dd class="min-w-0 break-words">{{ run.agentName || '未命名智能体' }}</dd>
      <dt class="text-[var(--ec-fg-muted)]">触发方式</dt>
      <dd>{{ run.trigger === 'manual' ? '手动运行' : '按计划运行' }}</dd>
      <dt class="text-[var(--ec-fg-muted)]">开始时间</dt>
      <dd>{{ formatDateTime(run.startedAt) }}</dd>
      <dt class="text-[var(--ec-fg-muted)]">结束时间</dt>
      <dd>{{ run.status === 'running' ? '进行中' : formatDateTime(run.finishedAt) }}</dd>
      <dt class="text-[var(--ec-fg-muted)]">耗时</dt>
      <dd>{{ run.status === 'running' ? '进行中' : formatDuration(run.durationMs) }}</dd>
      <dt class="text-[var(--ec-fg-muted)]">对话</dt>
      <dd>
        {{ run.conversationId ? `#${run.conversationId}` : '没有关联对话' }}
        <span v-if="run.archived" class="ml-2 text-xs text-[var(--ec-fg-muted)]">已归档</span>
      </dd>
    </dl>

    <div v-if="run?.summary" class="mt-4">
      <p class="text-xs tracking-wide text-[var(--ec-fg-muted)]">结果摘要</p>
      <!-- 摘要是助手正文，带标题、列表、代码块，按 Markdown 渲染；超长时窗口内滚动 -->
      <div
        class="mt-1 max-h-72 overflow-auto rounded-md border border-[var(--ec-border)] px-3 py-2"
      >
        <MarkdownBody :content="run.summary" />
      </div>
    </div>

    <div v-if="run?.error" class="mt-4">
      <p class="text-xs tracking-wide text-[var(--ec-fg-muted)]">错误信息</p>
      <p class="mt-1 text-sm leading-6 text-[var(--ec-danger)]">{{ run.error }}</p>
      <p class="mt-1 text-xs leading-5 text-[var(--ec-fg-muted)]">{{ failureHint(run.error) }}</p>
    </div>

    <template #footer>
      <UiButton @click="emit('update:show', false)">关闭</UiButton>
      <UiButton type="primary" :disabled="!hasConversation" @click="openConversation">
        跳转至会话
      </UiButton>
    </template>
  </UiDialog>
</template>
