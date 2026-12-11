<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import FileDocIcon from '@/components/icons/FileDocIcon.vue'
import type { EditorLineRef } from '@shared/editor'
import type { QuestionAnswerPayload, TimelineItem, ToolTimelineItem } from '../types'
import AskQuestionCard from './AskQuestionCard.vue'
import ChatInput from './ChatInput.vue'
import SkillSlashMenu from './SkillSlashMenu.vue'
import ChevronIcon from '@/components/icons/ChevronIcon.vue'
import MarkdownBody from './MarkdownBody.vue'
import ReasoningBlock from './ReasoningBlock.vue'
import TaskCard from './TaskCard.vue'
import SubAgentSection from './SubAgentSection.vue'
import TodoWriterCard from './TodoWriterCard.vue'
import CopyIcon from '@/components/icons/CopyIcon.vue'
import EditIcon from '@/components/icons/EditIcon.vue'
import { stripMentionMarkup } from '../agentMention'
import {
  refLabel,
  splitMessageSegments,
  stripFencedCode,
  type MessageSegment
} from '../messageChips'
import type { SkillOption } from '../skillSlash'
import { readApiBase, readApiKey } from '@/lib/sessionConfig'
import { useSkillSlash } from '../useSkillSlash'

const props = withDefaults(
  defineProps<{
    items: TimelineItem[]
    sending: boolean
    /** 当前助手可用的技能名，用来把发出的 `/技能名` 也画成胶囊 */
    skillNames?: string[]
    /** 技能详情，编辑消息时「/」菜单靠它过滤展示 */
    skills?: SkillOption[]
    /** 历史消息里的附件要靠它拼服务端地址 */
    conversationId?: number
  }>(),
  { skillNames: () => [], skills: () => [], conversationId: undefined }
)

/** 附件地址：刚发送的用本地预览，历史消息走服务端接口（api_key 带在查询串上）。 */
function attachmentSrc(index: number, messageId: string, preview?: string): string {
  if (preview) return preview
  const rawId = messageId.startsWith('m-') ? messageId.slice(2) : ''
  if (!rawId || !props.conversationId) return ''
  const key = readApiKey()
  const base = readApiBase().replace(/\/+$/, '')
  const path = `${base}/conversations/${props.conversationId}/attachments/${rawId}/${index}`
  return key ? `${path}?api_key=${encodeURIComponent(key)}` : path
}

const emit = defineEmits<{
  answer: [payload: QuestionAnswerPayload]
  editSend: [messageId: number, text: string]
  /** 已发送消息里的代码引用被点击：跳回编辑器 */
  'open-ref': [ref: EditorLineRef]
  /** 编辑时「/」菜单刚打开：让上层刷新一次技能绑定 */
  'refresh-skills': []
  /** 往上展开更早的记录：上层据此保持视口不跳 */
  'load-earlier': []
}>()

/**
 * 用户消息按「文本 / 代码引用 / 技能」切片，发出去之后保持和输入框一样的胶囊形态。
 * 围栏代码块只在气泡里回显胶囊，不回显原始代码；@ 召唤机器标记只给模型看，气泡里去掉。
 */
function segments(text: string): MessageSegment[] {
  return splitMessageSegments(stripFencedCode(stripMentionMarkup(text)), props.skillNames)
}

const openTools = ref<Record<string, boolean>>({})
const copiedId = ref('')
const editingId = ref('')
const draft = ref('')
const editorRef = ref<InstanceType<typeof ChatInput> | null>(null)

/**
 * 编辑旧消息的「/」选技能：和主输入框共用同一套状态机，
 * 但只列技能，不混 /git、/edit 这类会切换页面的快捷功能。
 */
const slash = useSkillSlash({
  skills: () => props.skills,
  text: () => draft.value,
  setText: (value) => {
    draft.value = value
  },
  area: () => editorRef.value,
  quickActions: () => false,
  onOpen: () => emit('refresh-skills')
})

watch(
  () => props.items,
  (items) => {
    if (editingId.value && !items.some((item) => item.id === editingId.value)) editingId.value = ''
  }
)

function serverMessageId(id: string): number | null {
  const match = /^m-(\d+)$/.exec(id)
  if (!match) return null
  const parsed = Number(match[1])
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function canEdit(item: Extract<TimelineItem, { kind: 'user' }>): boolean {
  return !props.sending && serverMessageId(item.id) != null
}

async function startEdit(item: Extract<TimelineItem, { kind: 'user' }>): Promise<void> {
  if (!canEdit(item)) return
  editingId.value = item.id
  draft.value = item.text
  await nextTick()
  editorRef.value?.focusAt(draft.value.length)
}

function cancelEdit(): void {
  editingId.value = ''
  slash.close()
}

function submitEdit(item: Extract<TimelineItem, { kind: 'user' }>): void {
  const text = draft.value.trim()
  const messageId = serverMessageId(item.id)
  if (!text || !messageId || props.sending) return
  editingId.value = ''
  slash.close()
  emit('editSend', messageId, text)
}

function onEditKeydown(event: KeyboardEvent, item: Extract<TimelineItem, { kind: 'user' }>): void {
  // 中文输入法里回车是确认候选词：组合中的按键一律不当作发送。
  if (event.isComposing || event.keyCode === 229) return
  if (slash.handleKeys(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelEdit()
    return
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
    event.preventDefault()
    submitEdit(item)
  }
}

function onEditInput(_value: string, caret: number): void {
  slash.track(caret)
}

function onEditCaret(caret: number): void {
  slash.track(caret)
}

async function copyMessage(id: string, text: string): Promise<void> {
  const value = text.trim()
  if (!value) return
  try {
    await writeClipboard(value)
    copiedId.value = id
    window.setTimeout(() => {
      if (copiedId.value === id) copiedId.value = ''
    }, 1500)
  } catch {
    copiedId.value = ''
  }
}

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    // 桌面端非安全上下文里 clipboard 可能不可用
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.left = '-9999px'
  document.body.appendChild(area)
  area.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(area)
  if (!ok) throw new Error('复制失败')
}

function toolOpen(id: string): boolean {
  const chosen = openTools.value[id]
  return chosen === undefined ? false : chosen
}

function toggleTool(id: string): void {
  openTools.value[id] = !toolOpen(id)
}

/** 这些工具自带卡片（任务计划 / 子代理 / 提问），不并入工具统计 */
const CARD_TOOL_NAMES = new Set(['todowriter', 'Task', 'AskQuestion', 'invoke_agent'])

const openGroups = ref<Record<string, boolean>>({})

/** 当前鼠标所在的轮次，用来只在悬停时露出该轮的复制按钮 */
const hoveredSeg = ref('')

function groupOpen(key: string): boolean {
  return openGroups.value[key] === true
}

function toggleGroup(key: string): void {
  openGroups.value[key] = !groupOpen(key)
}

type TimelineRow = { seg: string } & (
  | { type: 'item'; key: string; item: TimelineItem; index: number }
  | { type: 'capsule'; key: string; tools: ToolTimelineItem[] }
  | { type: 'copy'; key: string; text: string }
)

/**
 * 子智能体的回答已经作为一条消息直接展示在时间轴上，主智能体偶尔还会把同一句话
 * 再说一遍（例如只回「站得住。」）。这里按归一化文本比对，纯重复的正文不再重复占位。
 * 只做完全相等的判定，稍有不同的补充说明照常显示。
 */
const DUP_STRIP = /[\s，。！？、；：,.!?;:""''（）()【】[\]—…]/g
function normReply(text: string): string {
  return text.replace(DUP_STRIP, '')
}

/** 子智能体已经展示过的回答：只看 invoke_agent 的 toolResult，运行过程不再有实时镜像。 */
function subReplyText(item: ToolTimelineItem): string {
  const raw = (item.result || '').trim()
  if (!raw) return ''
  try {
    const value = JSON.parse(raw) as { summary?: unknown }
    return typeof value.summary === 'string' ? normReply(value.summary) : ''
  } catch {
    return normReply(raw)
  }
}

/**
 * 生成期间只保留最新一个正在执行的工具行，避免刷屏；
 * 一轮对话结束后，同一轮的工具合并成一条「已使用工具 x 次」放在该轮最顶部，
 * 并在该轮末尾只挂一个复制按钮。
 */
const rows = computed<TimelineRow[]>(() => {
  const items = props.items
  // 还没进历史的插话气泡不算一轮：它只是本轮末尾的一条「已送达」消息，
  // 按用户消息切段的话，当前这一轮会被它切成两段、工具立刻折叠成胶囊，看起来像跑完了。
  const isTurnStart = (item: TimelineItem | undefined): boolean =>
    item?.kind === 'user' && !item.steerPending
  let lastUser = -1
  for (let cursor = items.length - 1; cursor >= 0; cursor -= 1) {
    if (isTurnStart(items[cursor])) {
      lastUser = cursor
      break
    }
  }

  /** 按用户消息切分轮次，每段包含一条用户消息及其后的回复 */
  const segments: Array<[number, number]> = []
  let start = 0
  for (let cursor = 1; cursor <= items.length; cursor += 1) {
    if (cursor === items.length || isTurnStart(items[cursor])) {
      segments.push([start, cursor])
      start = cursor
    }
  }

  const out: TimelineRow[] = []
  for (const [from, to] of segments) {
    const live = props.sending && lastUser >= from && lastUser < to
    const seg = `seg-${from}`
    const tools: ToolTimelineItem[] = []
    let latestTool = -1
    // 本轮被召唤的子智能体已经显示过的回答：主智能体再原样说一遍就不重复占位
    const subReplies: string[] = []
    for (let cursor = from; cursor < to; cursor += 1) {
      const item = items[cursor]
      if (item?.kind === 'tool' && item.name === 'invoke_agent') {
        const reply = subReplyText(item)
        if (reply) subReplies.push(reply)
      }
    }
    const texts: string[] = []
    for (let cursor = from; cursor < to; cursor += 1) {
      const item = items[cursor]
      if (item?.kind === 'assistant' && item.text.trim()) {
        const text = item.text.trim()
        if (!subReplies.includes(normReply(text))) texts.push(text)
      }
      if (item?.kind === 'tool' && !CARD_TOOL_NAMES.has(item.name)) {
        tools.push(item)
        latestTool = cursor
      }
    }
    let capsuleDone = false
    // 生成中只在最后一个工具还没被正文接过时显示它，避免旧工具行一直挂着
    let toolVisible = latestTool >= 0
    if (toolVisible) {
      for (let cursor = latestTool + 1; cursor < to; cursor += 1) {
        const later = items[cursor]
        if (later?.kind === 'assistant' && later.text.trim()) {
          toolVisible = false
          break
        }
      }
    }
    const pushCapsule = (): void => {
      if (live || capsuleDone || !tools.length) return
      capsuleDone = true
      out.push({ type: 'capsule', seg, key: `group-${tools[0]?.id ?? out.length}`, tools })
    }
    for (let cursor = from; cursor < to; cursor += 1) {
      const item = items[cursor]
      if (!item) continue
      if (item.kind === 'user') {
        out.push({ type: 'item', seg, key: item.id, item, index: cursor })
        pushCapsule()
        continue
      }
      pushCapsule()
      if (!live && item.kind === 'tool' && !CARD_TOOL_NAMES.has(item.name)) continue
      // 生成中只显示最新一个仍在执行的工具，之前的工具行不再占位
      if (live && item.kind === 'tool' && !CARD_TOOL_NAMES.has(item.name)) {
        if (!toolVisible || cursor !== latestTool) continue
      }
      // 思考块结束后（此刻既没有正文也不在思考）整条助手消息不再占位
      if (item.kind === 'assistant' && !item.text.trim() && !assistantStreaming(cursor)) continue
      // 子智能体已经展示过同样的回答，不再重复一遍
      if (item.kind === 'assistant' && subReplies.includes(normReply(item.text.trim()))) continue
      out.push({ type: 'item', seg, key: item.id, item, index: cursor })
    }
    pushCapsule()
    if (!live && texts.length)
      out.push({ type: 'copy', seg, key: `copy-${from}`, text: texts.join('\n\n') })
  }
  return out
})

function toolPreview(args: string, result: string): string {
  return (result.trim() || args.trim()).replace(/\s+/g, ' ')
}

function assistantStreaming(index: number): boolean {
  if (!props.sending) return false
  if (props.items[index]?.kind !== 'assistant') return false
  for (let cursor = index + 1; cursor < props.items.length; cursor += 1) {
    const later = props.items[cursor]
    if (!later) continue
    // 末尾的插话浮层气泡不影响正文「正在流式输出」的判断。
    if (later.kind === 'user' && later.steerPending) continue
    if (later.kind === 'assistant' || later.kind === 'tool' || later.kind === 'user') return false
  }
  return true
}

/**
 * 首屏只渲染最近的一段：长会话一次挂上千个节点，滚动和切会话都会卡。
 * 更早的记录折成顶部一个「加载更早的消息」，点一次往前展开一批。
 */
const WINDOW_SIZE = 40
/** 手动展开后固定下来的起点（行下标）。null = 只显示最近 WINDOW_SIZE 行。 */
const pinnedStart = ref<number | null>(null)

// 换会话时间轴整段换掉，窗口也跟着回到首屏；切回来不会还停在上一段的展开量。
watch(
  () => props.conversationId,
  () => {
    pinnedStart.value = null
  }
)

/**
 * 展示区间的起点。钉住起点后新内容只会追加在末尾，
 * 已经翻出来的旧记录不会因为又发了一轮消息而被挤回折叠状态。
 */
const windowStart = computed(() => {
  const total = rows.value.length
  const tail = Math.max(0, total - WINDOW_SIZE)
  if (pinnedStart.value === null) return tail
  return Math.min(pinnedStart.value, tail)
})

const shownRows = computed(() => rows.value.slice(windowStart.value))

/** 折叠在前面、还没渲染的行数；按钮靠它决定显不显示。 */
const hiddenRows = computed(() => windowStart.value)

function loadEarlier(): void {
  if (hiddenRows.value <= 0) return
  pinnedStart.value = Math.max(0, windowStart.value - WINDOW_SIZE)
  emit('load-earlier')
}
</script>

<template>
  <div class="px-6 py-6">
    <div v-if="items.length === 0" class="mx-auto mt-24 max-w-lg text-center">
      <p class="text-xs tracking-[0.2em] text-[var(--ec-accent)]">YiGeChengZi Pro</p>
      <h2 class="mt-3 text-2xl font-semibold tracking-tight text-[var(--ec-fg)]">
        把任务交给 Every Buddy
      </h2>
      <p class="mt-3 text-sm leading-6 text-[var(--ec-fg-muted)]">
        一个橙子pro 自研的智能助手，能够帮助你完成各种任务。
      </p>
    </div>
    <div v-else class="mx-auto flex max-w-3xl flex-col gap-4" @mouseleave="hoveredSeg = ''">
      <button
        v-if="hiddenRows > 0"
        type="button"
        class="mx-auto rounded-full border border-[var(--ec-border)] px-3 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
        @click="loadEarlier"
      >
        加载更早的消息
      </button>
      <template v-for="row in shownRows" :key="row.key">
        <article v-if="row.type === 'capsule'" class="min-w-0" @mouseenter="hoveredSeg = row.seg">
          <button
            type="button"
            class="flex w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-xs text-[var(--ec-fg-muted)] opacity-80 hover:text-[var(--ec-fg)] hover:opacity-100"
            :aria-expanded="groupOpen(row.key)"
            @click="toggleGroup(row.key)"
          >
            <ChevronIcon :open="groupOpen(row.key)" />
            <span>已使用工具 {{ row.tools.length }} 次</span>
          </button>
          <div v-if="groupOpen(row.key)" class="mt-1.5 flex flex-col gap-0.5 pl-1">
            <div v-for="tool in row.tools" :key="tool.id" class="min-w-0">
              <button
                type="button"
                class="flex w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                :aria-expanded="toolOpen(tool.id)"
                @click="toggleTool(tool.id)"
              >
                <ChevronIcon :open="toolOpen(tool.id)" />
                <span class="shrink-0 font-mono">{{ tool.name }}</span>
                <span
                  v-if="toolPreview(tool.args, tool.result)"
                  class="min-w-0 flex-1 truncate font-mono"
                  >{{ toolPreview(tool.args, tool.result) }}</span
                >
              </button>
              <pre
                v-if="toolOpen(tool.id)"
                class="mt-1 max-h-64 overflow-auto pl-5 font-mono text-xs leading-5 whitespace-pre-wrap text-[var(--ec-fg)] select-text"
                >{{ tool.args }}{{ tool.result ? '\n' + tool.result : '' }}</pre>
            </div>
          </div>
        </article>
        <article
          v-else-if="row.type === 'copy'"
          class="flex justify-start transition-opacity"
          :class="hoveredSeg === row.seg ? 'opacity-100' : 'opacity-0 focus-within:opacity-100'"
          @mouseenter="hoveredSeg = row.seg"
        >
          <button
            type="button"
            class="grid h-6 w-6 place-items-center rounded-md hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
            :class="
              copiedId === row.key
                ? 'text-[var(--ec-accent)]'
                : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
            "
            :title="copiedId === row.key ? '已复制' : '复制'"
            :aria-label="copiedId === row.key ? '已复制' : '复制'"
            @click="copyMessage(row.key, row.text)"
          >
            <CopyIcon class="h-3.5 w-3.5" />
          </button>
        </article>
        <article v-else class="min-w-0" @mouseenter="hoveredSeg = row.seg">
          <div
            v-if="row.item.kind === 'user'"
            class="ml-auto flex w-full max-w-[85%] flex-col items-end"
          >
            <form
              v-if="editingId === row.item.id"
              class="relative w-full rounded-2xl border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-3 pt-2 pb-2 focus-within:border-[var(--ec-accent)]"
              @submit.prevent="submitEdit(row.item)"
            >
              <SkillSlashMenu
                v-if="slash.open.value"
                :items="slash.items.value"
                :active="slash.active.value"
                :skill-total="slash.skillTotal.value"
                @pick="slash.pick"
                @hover="slash.setActive"
              />
              <ChatInput
                ref="editorRef"
                v-model="draft"
                :rows="3"
                :skill-names="skillNames"
                class="select-text"
                placeholder="编辑消息，输入 / 可插入技能"
                aria-label="编辑消息"
                @keydown="onEditKeydown($event, row.item)"
                @input="onEditInput"
                @caret="onEditCaret"
                @open-ref="(ref) => emit('open-ref', ref)"
                @focus="slash.refresh()"
                @blur="slash.close()"
              />
              <div class="mt-1 flex items-center justify-between gap-2">
                <span class="text-[11px] text-[var(--ec-fg-muted)]">
                  Enter 发送 · Shift+Enter 换行
                </span>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    class="rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                    @click="cancelEdit"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    class="rounded-full px-3 py-1 text-xs disabled:cursor-default"
                    :class="
                      draft.trim()
                        ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)] hover:bg-[var(--accent-hover)]'
                        : 'bg-[color-mix(in_srgb,var(--ec-fg)_12%,transparent)] text-[var(--ec-fg-muted)]'
                    "
                    :disabled="!draft.trim() || sending"
                  >
                    发送
                  </button>
                </div>
              </div>
            </form>
            <div v-else class="group flex max-w-full flex-col items-end">
              <!-- 区块: 插话状态标 · .steer-chip -->
              <span
                v-if="row.item.steer"
                class="steer-chip"
                :class="
                  row.item.steerPending && !row.item.steerInjected ? 'is-pending' : 'is-injected'
                "
                :title="
                  row.item.steerPending && !row.item.steerInjected
                    ? '已经送达，模型会在下一步开始时收到这条插话'
                    : '已经注入当前这一轮'
                "
              >
                <i class="steer-chip__dot"></i>
                {{
                  row.item.steerPending && !row.item.steerInjected
                    ? '插话 · 已送达，模型下一步收到'
                    : '插话 · 已注入本轮'
                }}
              </span>
              <div
                v-if="row.item.attachments?.length"
                class="mb-1.5 flex max-w-full flex-wrap justify-end gap-2"
              >
                <a
                  v-for="(att, attIndex) in row.item.attachments"
                  :key="`${att.fileName}-${attIndex}`"
                  :href="attachmentSrc(attIndex, row.item.id, att.preview)"
                  :download="att.kind === 'image' ? undefined : att.fileName"
                  target="_blank"
                  rel="noreferrer"
                  class="block overflow-hidden rounded-xl border border-[var(--ec-border)] bg-[var(--ec-elevated)]"
                  :title="att.fileName"
                >
                  <img
                    v-if="att.kind === 'image'"
                    :src="attachmentSrc(attIndex, row.item.id, att.preview)"
                    :alt="att.fileName"
                    class="max-h-60 max-w-60 object-cover"
                  />
                  <span
                    v-else
                    class="flex items-center gap-2 px-2.5 py-2 text-xs text-[var(--ec-fg)]"
                  >
                    <FileDocIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
                    <span class="max-w-48 truncate">{{ att.fileName }}</span>
                  </span>
                </a>
              </div>
              <div
                class="max-w-full min-w-0 rounded-2xl bg-[var(--ec-accent)] px-4 py-3 text-sm leading-6 break-words whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--ec-on-accent)] select-text"
              >
                <template v-for="(seg, segIndex) in segments(row.item.text)" :key="segIndex">
                  <span v-if="seg.kind === 'text'">{{ seg.text }}</span>
                  <button
                    v-else-if="seg.kind === 'ref'"
                    type="button"
                    class="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--ec-on-accent)_38%,transparent)] bg-[color-mix(in_srgb,var(--ec-on-accent)_15%,transparent)] px-2 py-0 align-middle font-mono text-[0.92em] leading-5 whitespace-nowrap hover:bg-[color-mix(in_srgb,var(--ec-on-accent)_28%,transparent)]"
                    :title="`在编辑器中打开 ${seg.token}`"
                    @click="emit('open-ref', seg.ref)"
                  >
                    {{ refLabel(seg.token) }}
                  </button>
                  <span
                    v-else
                    class="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-full border border-[color-mix(in_srgb,#d4a017_45%,transparent)] bg-[color-mix(in_srgb,#d4a017_18%,transparent)] px-2 py-0 align-middle font-mono text-[0.92em] font-semibold leading-5 whitespace-nowrap text-[#d4a017]"
                    title="技能"
                  >
                    {{ seg.text }}
                  </span>
                </template>
              </div>
              <div
                class="mt-1 flex gap-1 transition-opacity"
                :class="
                  copiedId === row.item.id
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                "
              >
                <button
                  type="button"
                  class="grid h-6 w-6 place-items-center rounded-md hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
                  :class="
                    copiedId === row.item.id
                      ? 'text-[var(--ec-accent)]'
                      : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
                  "
                  :title="copiedId === row.item.id ? '已复制' : '复制'"
                  :aria-label="copiedId === row.item.id ? '已复制' : '复制'"
                  @click="copyMessage(row.item.id, row.item.text)"
                >
                  <CopyIcon class="h-3.5 w-3.5" />
                </button>
                <button
                  v-if="canEdit(row.item)"
                  type="button"
                  class="grid h-6 w-6 place-items-center rounded-md text-[var(--ec-fg-muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                  title="编辑"
                  aria-label="编辑"
                  @click="startEdit(row.item)"
                >
                  <EditIcon class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
          <div
            v-else-if="row.item.kind === 'assistant'"
            class="group min-w-0 text-sm leading-6 text-[var(--ec-fg)]"
          >
            <ReasoningBlock
              v-if="row.item.reasoning.trim()"
              :content="row.item.reasoning"
              :live="assistantStreaming(row.index) && !row.item.text.trim()"
            />
            <MarkdownBody
              v-if="row.item.text"
              :content="row.item.text"
              :streaming="assistantStreaming(row.index)"
            />
          </div>
          <TodoWriterCard
            v-else-if="row.item.kind === 'tool' && row.item.name === 'todowriter'"
            :item="row.item"
          />
          <TaskCard
            v-else-if="row.item.kind === 'tool' && row.item.name === 'Task'"
            :item="row.item"
          />
          <AskQuestionCard
            v-else-if="row.item.kind === 'tool' && row.item.name === 'AskQuestion'"
            :item="row.item"
            @answer="emit('answer', $event)"
          />
          <SubAgentSection
            v-else-if="row.item.kind === 'tool' && row.item.name === 'invoke_agent'"
            :item="row.item"
            :data-sub-agent="row.item.id"
          />
          <div v-else-if="row.item.kind === 'tool'">
            <button
              type="button"
              class="flex w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
              :aria-expanded="toolOpen(row.item.id)"
              @click="toggleTool(row.item.id)"
            >
              <ChevronIcon :open="toolOpen(row.item.id)" />
              <span
                class="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                :class="
                  row.item.pending
                    ? 'animate-pulse bg-[var(--ec-accent)]'
                    : 'bg-[var(--ec-fg-muted)]'
                "
              />
              <span
                class="shrink-0 font-mono"
                :class="row.item.pending ? 'text-[var(--ec-accent)]' : ''"
                >{{ row.item.name
                }}{{ toolPreview(row.item.args, row.item.result) ? ':' : '' }}</span
              >
              <span
                v-if="toolPreview(row.item.args, row.item.result)"
                class="min-w-0 flex-1 truncate font-mono"
                >{{ toolPreview(row.item.args, row.item.result) }}</span
              >
            </button>
            <pre
              v-if="toolOpen(row.item.id)"
              class="mt-1 max-h-64 overflow-auto pl-5 font-mono text-xs leading-5 whitespace-pre-wrap text-[var(--ec-fg)] select-text"
              >{{ row.item.args }}{{ row.item.result ? '\n' + row.item.result : '' }}</pre>
          </div>
          <p
            v-else
            class="text-sm"
            :class="
              row.item.tone === 'error' ? 'text-[var(--ec-danger)]' : 'text-[var(--ec-fg-muted)]'
            "
          >
            {{ row.item.text }}
          </p>
        </article>
      </template>
      <p v-if="sending" class="text-xs text-[var(--ec-fg-muted)]">正在生成…</p>
    </div>
  </div>
</template>

<style scoped>
/* 区块锚点：插话状态标。删掉上面那段模板时，这条规则一起删。 */
.steer-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  padding: 2px 8px;
  border: 1px solid var(--ec-field-border);
  border-radius: 9999px;
  background: var(--ec-canvas-inset);
  font-size: 11px;
  line-height: 16px;
  color: var(--ec-fg-muted);
}

.steer-chip__dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: currentColor;
  opacity: 0.55;
}

/* 已送达、还没到步边界：强调色 + 呼吸点，让人看得出它还在等模型接手。 */
.steer-chip.is-pending {
  border-color: color-mix(in srgb, var(--ec-accent) 40%, transparent);
  background: color-mix(in srgb, var(--ec-accent) 10%, var(--ec-canvas-inset));
  color: var(--ec-accent);
}

.steer-chip.is-pending .steer-chip__dot {
  opacity: 1;
  animation: steer-chip-pulse 1.2s ease-in-out infinite;
}

@keyframes steer-chip-pulse {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.25;
  }
}
</style>
