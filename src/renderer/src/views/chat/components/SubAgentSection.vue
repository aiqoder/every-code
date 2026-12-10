<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ToolTimelineItem } from '../types'
import ChevronIcon from '@/components/icons/ChevronIcon.vue'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import MarkdownBody from './MarkdownBody.vue'

/**
 * 主会话里的子智能体结果卡片。
 *
 * @ 召唤的子智能体在服务端执行，界面只拿得到 invoke_agent 的 toolResult：
 * 运行中是工具行本身（还没结果），结束后把结果 JSON 里的答复、改动文件、
 * 署名展示出来。运行过程的思考与工具调用不再镜像到主会话。
 */
const props = defineProps<{
  item: ToolTimelineItem
}>()

interface InvokeAgentResult {
  summary: string
  artifacts: string[]
  error: string
  agentName: string
  agentAvatar: string
  stopped: boolean
}

/** 历史回放：toolResult 里的结构化结果。 */
const parsed = computed<InvokeAgentResult>(() => {
  const raw = (props.item.result || '').trim()
  const empty: InvokeAgentResult = {
    summary: '',
    artifacts: [],
    error: '',
    agentName: '',
    agentAvatar: '',
    stopped: false
  }
  if (!raw) return empty
  try {
    const value = JSON.parse(raw) as {
      summary?: unknown
      artifacts?: unknown
      error?: unknown
      agentName?: unknown
      agentAvatar?: unknown
      stopped?: unknown
    }
    return {
      summary: typeof value.summary === 'string' ? value.summary : '',
      artifacts: Array.isArray(value.artifacts)
        ? value.artifacts.filter((text): text is string => typeof text === 'string')
        : [],
      error: typeof value.error === 'string' ? value.error : '',
      agentName: typeof value.agentName === 'string' ? value.agentName : '',
      agentAvatar: typeof value.agentAvatar === 'string' ? value.agentAvatar : '',
      stopped: value.stopped === true
    }
  } catch {
    // 不是 JSON（旧数据/服务端拼了别的文本）：整段当正文显示，别让过程消失。
    return { ...empty, summary: raw }
  }
})

/** 任务说明：从工具参数里取，运行中和回放都能读。 */
const task = computed(() => {
  try {
    const args = JSON.parse(props.item.args || '{}') as { task?: unknown }
    return typeof args.task === 'string' ? args.task : ''
  } catch {
    return ''
  }
})

const agentName = computed(() => parsed.value.agentName || '子智能体')
const agentAvatar = computed(() => parsed.value.agentAvatar || '')

const status = computed<{ text: string; tone: string }>(() => {
  if (props.item.pending) return { text: '运行中', tone: 'live' }
  if (parsed.value.stopped) return { text: '已停止', tone: 'muted' }
  if (parsed.value.error) return { text: '失败', tone: 'error' }
  return { text: '已完成', tone: 'done' }
})

const running = computed(() => status.value.tone === 'live')

/** 展开态：跑的时候默认展开、结束自动收起；历史回放（一进来就是已完成）也保持收起。 */
const expanded = ref(running.value)

function toggle(): void {
  expanded.value = !expanded.value
}

/** 有没有过程可折叠：任务、产物，任一存在就留一个「执行过程」。 */
const hasProcess = computed(() => Boolean(task.value || parsed.value.artifacts.length))
</script>

<template>
  <section class="sub-agent-section my-3 flex gap-2.5" :data-sub-agent="item.id">
    <!-- 和日常聊天一样：头像在左，名字在上，回答紧跟名字下面 -->
    <UiAvatar class="mt-0.5" :name="agentName" :image="agentAvatar" :size="28" />
    <div class="min-w-0 flex-1">
      <header class="flex min-w-0 items-center gap-1.5">
        <span class="min-w-0 truncate text-xs font-semibold text-[var(--ec-fg)]">{{
          agentName
        }}</span>
        <span
          class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-4"
          :class="
            status.tone === 'live'
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
              : status.tone === 'error'
                ? 'bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] text-[var(--ec-danger)]'
                : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
          "
          >{{ status.text }}</span
        >
        <span class="flex-1" />
        <button
          v-if="hasProcess"
          type="button"
          class="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
          :title="expanded ? '收起执行过程' : '执行过程'"
          :aria-label="expanded ? '收起执行过程' : '执行过程'"
          :aria-expanded="expanded"
          @click="toggle"
        >
          <ChevronIcon :open="expanded" class="h-3 w-3" />
        </button>
      </header>

      <!-- 回答正文：直接以这条消息的内容出现，不再塞进「子任务」卡片 -->
      <MarkdownBody
        v-if="parsed.summary"
        :content="parsed.summary"
        class="mt-1 text-sm leading-6 text-[var(--ec-fg)]"
      />
      <p v-if="running && !parsed.summary" class="mt-1 text-xs text-[var(--ec-fg-muted)]">
        正在执行…
      </p>
      <p v-if="parsed.error && !running" class="mt-1 text-xs text-[var(--ec-danger)]">
        {{ parsed.error }}
      </p>

      <!-- 过程折叠：任务说明与产物收在这里；答完自动收起、只留回答 -->
      <div v-if="hasProcess" v-show="expanded" class="mt-1.5 border-l border-[var(--ec-border)] pl-2.5">
        <p v-if="task" class="mb-2 text-xs leading-5 whitespace-pre-wrap text-[var(--ec-fg)]">
          <span class="text-[var(--ec-fg-muted)]">任务：</span>{{ task }}
        </p>
        <div v-if="parsed.artifacts.length" class="mt-2 flex flex-wrap items-center gap-1.5">
          <span class="text-[11px] text-[var(--ec-fg-muted)]">产物</span>
          <span
            v-for="path in parsed.artifacts"
            :key="path"
            class="max-w-[18rem] truncate rounded bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ec-fg)]"
            :title="path"
            >{{ path }}</span
          >
        </div>
      </div>
    </div>
  </section>
</template>
