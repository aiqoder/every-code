<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ArrowUpIcon from '@/components/icons/ArrowUpIcon.vue'
import BoltIcon from '@/components/icons/BoltIcon.vue'
import FileDocIcon from '@/components/icons/FileDocIcon.vue'
import PaperclipIcon from '@/components/icons/PaperclipIcon.vue'
import XWideIcon from '@/components/icons/XWideIcon.vue'
import { onClickOutside } from '@vueuse/core'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useMessage } from '@/components/ui/feedback'
import ModelPicker from './ModelPicker.vue'
import ChatInput from './ChatInput.vue'
import SkillSlashMenu from './SkillSlashMenu.vue'
import AgentMentionMenu from './AgentMentionMenu.vue'
import QuickSendPanel from './QuickSendPanel.vue'
import WorkspaceMenu from './WorkspaceMenu.vue'
import type { SelectOption } from '@/components/ui/types'
import type { EditorLineRef } from '@shared/editor'
import { type AgentItem, type ModelItem } from '@/api/catalog'
import type { ChatAttachmentInput } from '@/api/chat'
import type { QuickAction, SkillOption } from '../skillSlash'
import { useSkillSlash } from '../useSkillSlash'
import { useAgentMention } from '../useAgentMention'

const props = defineProps<{
  agents: AgentItem[]
  models: ModelItem[]
  agentId: string
  modelId: number | null
  /** 本轮思考强度；空串 = 跟随模型默认 */
  reasoningEffort?: string
  /** 本轮上下文窗口（token）；0 = 模型上限 */
  contextLimit?: number
  /** 思考档位 → 显示名（服务端 presets 下发） */
  effortLabels?: Record<string, string>
  /** 上下文窗口候选（服务端 presets 下发） */
  contextWindows?: Array<{ value: number; label: string }>
  sending: boolean
  /** 正在建会话 / 提交这条消息：消息还没上屏，发送键显示 loading */
  posting?: boolean
  /** 已点停止、等服务端确认的这一小段：按钮切成「正在停止会话…」并禁止再点 */
  stopping?: boolean
  seed?: string
  seedKey?: number
  /** 当前智能体绑定的技能，输入「/」时供选择 */
  skills?: SkillOption[]
  /** 智能体列表还在加载：无法选择，提示等列表回来 */
  agentsLoading?: boolean
  /** 智能体列表加载失败：给出重试入口 */
  agentsError?: string
  /** 当前项目目录 */
  workspace?: string
  /** 可切换的项目目录（侧栏里能看到的全部项目） */
  directories?: string[]
  /** 用户自定义的项目名称，key 为目录路径 */
  workspaceNames?: Record<string, string>
  /**
   * 会话已经落库：主智能体在创建时就定了，这里只展示徽章、不再给选择。
   * 想临时借力就用 @ 召唤别的智能体。
   */
  /**
   * 这条会话「每条消息都自动召唤」的智能体；和主智能体分开，
   * 空表示不自动召唤，由主智能体自己干。
   */
  summonAgentId?: string
}>()

const emit = defineEmits<{
  'update:summonAgentId': [value: string]
  'update:modelId': [value: number]
  'update:reasoningEffort': [value: string]
  'update:contextLimit': [value: number]
  /** 模型下拉里的「配置自定义模型…」：打开设置 → 模型 */
  'configure-model': []
  /** steer=true：运行中插话，注入当前这一轮而不是排队 */
  send: [text: string, attachments: ChatAttachmentInput[], steer: boolean]
  stop: []
  /** 点击输入框里的代码引用，交给 ChatView 跳到编辑器 */
  'open-ref': [ref: EditorLineRef]
  /** 草稿变化：上层按目录记住，切走再回来能接着写 */
  'draft-change': [text: string]
  /** 选中 /git、/edit 这类快捷功能：打开对应页面 */
  'quick-action': [page: QuickAction['page']]
  /** 菜单刚打开：让上层静默刷新当前智能体绑定的技能（服务端可能刚改过绑定） */
  'refresh-skills': []
  /** 重新拉取服务端智能体列表 */
  'reload-agents': []
  /** 在输入框里切换项目目录 */
  'change-workspace': [path: string]
  /** 新建项目 */
  'create-workspace': []
}>()

const message = useMessage()
const draft = ref(props.seed || '')

watch(draft, (value) => emit('draft-change', value))

watch(
  () => props.seedKey,
  () => {
    // 目录没有草稿时同样要清空，否则上一个目录的内容会留在新目录里。
    draft.value = props.seed || ''
  }
)

/**
 * 当前会话主动选中的智能体：只认仍在服务端列表里的 id。
 * 为空表示「跟随服务端默认」，输入框里就显示一个「+」。
 */
const selectedAgentId = computed(() => {
  const id = props.agentId.trim()
  return id && props.agents.some((agent) => agent.agentId === id) ? id : ''
})

/** 自动召唤候选：主智能体自己去不掉（召唤自己会被子运行守卫拒绝）。 */
const summonOptions = computed<SelectOption[]>(() =>
  props.agents
    .filter((agent) => agent.agentId && agent.agentId !== selectedAgentId.value)
    .map((agent) => ({
      label: agent.isDefault ? `${agent.name}（默认）` : agent.name,
      value: agent.agentId,
      avatar: agent.avatar || ''
    }))
)

const summonSelectedId = computed(() => {
  const id = (props.summonAgentId || '').trim()
  return id && summonOptions.value.some((item) => item.value === id) ? id : ''
})

function onSummonChange(value: string | number): void {
  emit('update:summonAgentId', String(value))
}

function onSummonClear(): void {
  emit('update:summonAgentId', '')
}

// ---- 图片 / 文件附件 ----
/** 服务端口径：最多 5 个、单个 8MB，文本、图片（png/jpeg/gif/webp）、PDF 都收。 */
const MAX_ATTACHMENTS = 5
const MAX_ATTACHMENT_BYTES = 8 << 20
const attachments = ref<ChatAttachmentInput[]>([])
const attachmentError = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
const dragActive = ref(false)

function pickAttachments(): void {
  attachmentError.value = ''
  fileInput.value?.click()
}

function onFilePicked(event: Event): void {
  const input = event.target as HTMLInputElement
  void addFiles(Array.from(input.files || []))
  input.value = ''
}

function readAsAttachment(file: File): Promise<ChatAttachmentInput> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const data = result.slice(result.indexOf(',') + 1)
      if (!data) {
        reject(new Error(`${file.name} 读取失败`))
        return
      }
      resolve({
        fileName: file.name || 'image.png',
        mimeType: file.type || 'application/octet-stream',
        data
      })
    }
    reader.onerror = () => reject(new Error(`${file.name} 读取失败`))
    reader.readAsDataURL(file)
  })
}

async function addFiles(files: File[]): Promise<void> {
  attachmentError.value = ''
  const room = MAX_ATTACHMENTS - attachments.value.length
  if (room <= 0) {
    attachmentError.value = `最多 ${MAX_ATTACHMENTS} 个附件`
    return
  }
  const accepted = files.slice(0, room)
  const oversized = accepted.find((file) => file.size > MAX_ATTACHMENT_BYTES)
  if (oversized) {
    attachmentError.value = `${oversized.name} 超过 8MB`
    return
  }
  try {
    const read = await Promise.all(accepted.map(readAsAttachment))
    attachments.value = [...attachments.value, ...read]
    if (files.length > room) attachmentError.value = `最多 ${MAX_ATTACHMENTS} 个附件`
  } catch (err) {
    attachmentError.value = err instanceof Error ? err.message : '附件读取失败'
  }
}

function removeAttachment(index: number): void {
  attachments.value = attachments.value.filter((_, i) => i !== index)
  attachmentError.value = ''
}

/** 粘贴进来的是截图 / 文件时拦下来转成附件，纯文本仍走输入框。 */
function onPaste(event: ClipboardEvent): void {
  const files = Array.from(event.clipboardData?.files || [])
  if (!files.length) return
  event.preventDefault()
  void addFiles(files)
}

function onDragOver(event: DragEvent): void {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  dragActive.value = true
}

function onDragLeave(): void {
  dragActive.value = false
}

function onDrop(event: DragEvent): void {
  dragActive.value = false
  const files = Array.from(event.dataTransfer?.files || [])
  if (!files.length) return
  event.preventDefault()
  void addFiles(files)
}

function attachmentPreview(item: ChatAttachmentInput): string {
  return `data:${item.mimeType};base64,${item.data}`
}

function isImageAttachment(item: ChatAttachmentInput): boolean {
  return item.mimeType.startsWith('image/')
}

function attachmentSize(item: ChatAttachmentInput): string {
  const bytes = Math.round((item.data.length * 3) / 4)
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)}MB`
    : `${Math.max(1, Math.round(bytes / 1024))}KB`
}

/** 选中的模型是否收附件：false 时直接拦在发送前，草稿和附件都留在原地。 */
const modelSupportsAttachment = computed(() => {
  if (props.modelId == null) return true
  const hit = props.models.find((model) => model.id === props.modelId)
  return hit?.attachment !== false
})

/** steer=true 表示运行中插话：直接注入当前这一轮，而不是排到队尾。 */
function submit(steer = false): void {
  const text = draft.value.trim()
  if (attachments.value.length && !modelSupportsAttachment.value) {
    message.warning('当前模型不支持附件，换一个支持附件的模型，或先去掉附件')
    return
  }
  // 生成中也可以发：上层会把它排到队尾；插话则由上层注入正在跑的这一轮。
  // 服务端要求附件必须带正文，所以附件不单独发。
  if (!text) return
  slash.close()
  mention.close()
  quickOpen.value = false
  emit('send', text, attachments.value, steer)
  draft.value = ''
  attachments.value = []
  attachmentError.value = ''
}

const canSend = computed(() => !!draft.value.trim())

// ---- 快捷发送 ----
const quickOpen = ref(false)
const quickBtnRef = ref<HTMLElement | null>(null)
/** 面板容器：点面板内部不算「点外部」，否则一点编辑就先把面板关了 */
const quickPanelHostRef = ref<HTMLElement | null>(null)

onClickOutside(
  quickBtnRef,
  () => {
    // 面板里的分类/编辑弹窗是 Teleport 到 body 的，点它们时不能连带收起面板。
    if (document.querySelector('.ec-stage')) return
    quickOpen.value = false
  },
  { ignore: [quickPanelHostRef] }
)

/** 点一条话术：填进输入框由用户自己确认发送，输入框里的草稿保留。 */
function onQuickPick(text: string): void {
  quickOpen.value = false
  // 已有草稿时补一个换行，避免和最后一行粘在一起。
  const needsBreak = draft.value.length > 0 && !/\s$/.test(draft.value)
  insertText((needsBreak ? '\n' : '') + text)
  // 插入后把焦点交给输入框，光标停在话术末尾，方便接着改。
  areaRef.value?.focusAt()
}

// ---- 「@」召唤智能体 ----
/** 可召唤的候选：本机可用智能体，排除当前会话自己的主智能体。 */
const mentionAgents = computed(() =>
  props.agents
    .filter((agent) => agent.agentId && agent.agentId !== selectedAgentId.value)
    .map((agent) => ({
      agentId: agent.agentId,
      name: agent.name,
      description: agent.description,
      avatar: agent.avatar || ''
    }))
)

const mention = useAgentMention({
  agents: () => mentionAgents.value,
  excludeAgentId: () => selectedAgentId.value,
  text: () => draft.value,
  setText: (value) => {
    draft.value = value
  },
  area: () => areaRef.value
})

const mentionOpen = mention.open
const mentionItems = mention.items
const mentionActive = mention.active
const mentionTotal = mention.total

/** 「@」菜单和「/」菜单不会同时出现：后触发的那个接管按键。 */
function activeMenuKeys(event: KeyboardEvent): boolean {
  if (mention.open.value) return mention.handleKeys(event)
  return slash.handleKeys(event)
}

// ---- 「/」选技能 ----
const areaRef = ref<InstanceType<typeof ChatInput> | null>(null)
/** 斜杠菜单的交互状态与「编辑消息」共用一套实现，两处行为保持一致。 */
const slash = useSkillSlash({
  skills: () => props.skills || [],
  text: () => draft.value,
  setText: (value) => {
    draft.value = value
  },
  area: () => areaRef.value,
  onAction: (page) => emit('quick-action', page),
  onOpen: () => emit('refresh-skills')
})

const slashOpen = slash.open
const slashItems = slash.items
const slashActive = slash.active
const skillTotal = slash.skillTotal
const skillNames = slash.skillNames

function onInput(value: string, pos: number): void {
  draft.value = value
  slash.track(pos)
  mention.track(pos)
}

function onCaret(pos: number): void {
  slash.track(pos)
  mention.track(pos)
}

/** 失焦：两个菜单都收起，别留一个悬空的面板。 */
function onBlur(): void {
  slash.close()
  mention.close()
}

function onKeydown(event: KeyboardEvent): void {
  // 输入法组合中的 Enter 是确认候选词，不能触发发送或选中。
  if (event.isComposing || event.keyCode === 229) return
  if (activeMenuKeys(event)) return
  const withModifier = event.metaKey || event.ctrlKey
  // 回车直接发送；Shift+Enter 换行。Cmd/Ctrl+Enter 作为输入法上屏后的显式发送，
  // 避免中文输入法把确认候选词的回车吞掉后还要再按一次。
  // 运行中：普通回车排队，Cmd/Ctrl+Enter 插话（注入当前这一轮，不打断）。
  if (event.key === 'Enter' && (withModifier || !event.shiftKey)) {
    event.preventDefault()
    submit(Boolean(withModifier) && props.sending)
  }
}

// ---- 页面收窄：模型选择只留官方小图标 ----
/** 输入卡窄于此宽度时，选中的模型只留官方小图标（认不出厂商的照常显示文字）。 */
const NARROW_WIDTH = 560
/** 观察输入卡宽度，低于阈值就把选中的模型收成一个小图标。 */
const cardRef = ref<HTMLElement | null>(null)
const narrow = ref(false)
let cardObserver: ResizeObserver | null = null

onMounted(() => {
  if (!cardRef.value) return
  cardObserver = new ResizeObserver((entries) => {
    const width = entries[0]?.contentRect.width ?? 0
    narrow.value = width > 0 && width < NARROW_WIDTH
  })
  cardObserver.observe(cardRef.value)
})

onUnmounted(() => {
  cardObserver?.disconnect()
  cardObserver = null
})

function insertText(text: string): void {
  areaRef.value?.insertText(text)
}

/** 编辑器收起后把焦点还给输入框，接着对话。 */
function focus(): void {
  areaRef.value?.focusAt()
}

defineExpose({ insertText, focus })
</script>

<template>
  <form
    class="px-4 pt-2 pb-4"
    @submit.prevent="submit()"
    @paste="onPaste"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div class="relative mx-auto max-w-3xl">
      <!-- 快捷发送面板：贴在输入框上方，点外部 / Esc 收起 -->
      <div v-if="quickOpen" ref="quickPanelHostRef">
        <QuickSendPanel @close="quickOpen = false" @pick="onQuickPick" />
      </div>

      <div
        ref="cardRef"
        class="composer-card relative rounded-2xl border px-3 pt-1 pb-2"
        :class="dragActive ? 'border-[var(--ec-accent)]' : ''"
      >
        <div v-if="attachments.length" class="mt-2.5 flex flex-wrap gap-2">
          <div
            v-for="(item, index) in attachments"
            :key="`${item.fileName}-${index}`"
            class="group/att relative flex w-44 items-center gap-2 overflow-visible rounded-xl border border-[var(--ec-border)] bg-[color-mix(in_srgb,var(--ec-fg)_6%,var(--ec-field))] p-1.5 shadow-sm"
          >
            <img
              v-if="isImageAttachment(item)"
              :src="attachmentPreview(item)"
              :alt="item.fileName"
              class="h-11 w-11 shrink-0 rounded-lg object-cover ring-1 ring-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)]"
            />
            <span
              v-else
              class="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)] text-[var(--ec-accent)]"
            >
              <FileDocIcon class="h-7 w-7" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs leading-4 text-[var(--ec-fg)]">{{
                item.fileName
              }}</span>
              <span class="mt-0.5 block text-[10px] leading-3 text-[var(--ec-fg-muted)]">{{
                attachmentSize(item)
              }}</span>
            </span>
            <button
              type="button"
              class="absolute -top-1.5 -right-1.5 hidden h-5 w-5 place-items-center rounded-full bg-[var(--ec-fg)] text-[var(--ec-canvas)] shadow group-hover/att:grid hover:brightness-110"
              :aria-label="`移除 ${item.fileName}`"
              :title="`移除 ${item.fileName}`"
              @click="removeAttachment(index)"
            >
              <XWideIcon class="h-2.5 w-2.5" />
            </button>
          </div>
        </div>
        <p v-if="attachmentError" class="mt-1 text-xs text-[var(--ec-danger)]">
          {{ attachmentError }}
        </p>
        <input
          ref="fileInput"
          type="file"
          multiple
          class="hidden"
          accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/*,.md,.json,.csv,.log,.yml,.yaml"
          @change="onFilePicked"
        />
        <AgentMentionMenu
          v-if="mentionOpen"
          :items="mentionItems"
          :active="mentionActive"
          :total="mentionTotal"
          @pick="mention.pick"
          @hover="mention.setActive"
        />
        <SkillSlashMenu
          v-if="slashOpen"
          :items="slashItems"
          :active="slashActive"
          :skill-total="skillTotal"
          @pick="slash.pick"
          @hover="slash.setActive"
        />
        <ChatInput
          ref="areaRef"
          v-model="draft"
          :rows="2"
          :skill-names="skillNames"
          placeholder="想干什么就告诉我？@ 召唤别的智能体，/ 打开快捷功能"
          class="select-text"
          @keydown="onKeydown"
          @input="onInput"
          @caret="onCaret"
          @open-ref="(ref) => emit('open-ref', ref)"
          @focus="slash.refresh()"
          @blur="onBlur"
        />
        <div class="mt-1 flex items-center gap-1">
          <!-- 原来那个智能体位置只放一个选择器：选中的就是「每条消息自动召唤」的目标，
               没选时还是原来的 + 号，不额外显示默认智能体 -->
          <div class="min-w-0 max-w-48 shrink">
            <button
              v-if="agentsError"
              type="button"
              class="flex h-7 max-w-full items-center gap-1 truncate rounded-md px-1.5 text-xs text-[var(--ec-danger)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)]"
              title="智能体列表加载失败，点击重试"
              @click="emit('reload-agents')"
            >
              智能体加载失败 · 重试
            </button>
            <UiSelect
              v-else
              class="summon-select"
              variant="ghost"
              size="medium"
              compact-empty
              :model-value="summonSelectedId || null"
              :options="summonOptions"
              :disabled="summonOptions.length === 0"
              :placeholder="agentsLoading ? '加载智能体…' : '自动召唤智能体'"
              title="选中后每条消息都会自动召唤它（等同于每轮 @）"
              clearable
              @update:model-value="onSummonChange"
              @clear="onSummonClear"
            />
          </div>
          <button
            type="button"
            class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
            aria-label="添加图片或文件"
            title="添加图片或文件（也可直接粘贴、拖进来）"
            @click="pickAttachments"
          >
            <PaperclipIcon class="h-[18px] w-[18px]" />
          </button>
          <button
            ref="quickBtnRef"
            type="button"
            class="grid h-7 w-7 shrink-0 place-items-center rounded-md"
            :class="
              quickOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
            "
            :aria-expanded="quickOpen"
            aria-label="快捷发送"
            title="快捷发送"
            @click="quickOpen = !quickOpen"
          >
            <BoltIcon class="h-[17px] w-[17px]" />
          </button>
          <!-- 项目选择贴着快捷发送放：换项目就是换这条消息的落地目录 -->
          <WorkspaceMenu
            class="ec-workspace-menu shrink-0"
            :workspace="props.workspace || ''"
            :directories="props.directories || []"
            :workspace-names="props.workspaceNames || {}"
            @change="(path) => emit('change-workspace', path)"
            @create="emit('create-workspace')"
          />
          <span class="flex-1" />
          <div class="min-w-0 max-w-48 shrink">
            <ModelPicker
              :models="models"
              :model-id="modelId"
              :reasoning-effort="reasoningEffort || ''"
              :context-limit="contextLimit || 0"
              :effort-labels="effortLabels || {}"
              :context-windows="contextWindows || []"
              :condensed="narrow"
              placeholder="模型"
              @update:model-id="(value) => emit('update:modelId', value)"
              @update:reasoning-effort="(value) => emit('update:reasoningEffort', value)"
              @update:context-limit="(value) => emit('update:contextLimit', value)"
              @configure-model="emit('configure-model')"
            />
          </div>
          <!-- 点了停止先把按钮切成「正在停止会话…」：看得见反馈，也不会被连点重复触发 -->
          <!-- 消息还没上屏：发送键转圈，等这条消息进了时间轴再交回「停止生成」 -->
          <button
            v-if="posting"
            type="button"
            class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--ec-fg)] text-[var(--ec-canvas)]"
            disabled
            aria-label="正在发送"
            title="正在发送消息…"
          >
            <span
              class="h-3 w-3 shrink-0 animate-spin rounded-full border border-current border-t-transparent"
            />
          </button>
          <button
            v-else-if="stopping"
            type="button"
            class="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ec-fg)] px-3 text-[11px] text-[var(--ec-canvas)]"
            disabled
            aria-label="正在停止会话"
            title="正在停止会话…"
          >
            <span
              class="h-3 w-3 shrink-0 animate-spin rounded-full border border-current border-t-transparent"
            />
            正在停止会话…
          </button>
          <button
            v-else-if="sending && !canSend"
            type="button"
            class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--ec-fg)] text-[var(--ec-canvas)] hover:brightness-110"
            aria-label="停止生成"
            title="停止生成"
            @click="emit('stop')"
          >
            <span class="h-2.5 w-2.5 rounded-[2px] bg-current" />
          </button>
          <!-- 生成中也有输入内容时给发送键：点下去是排队，等这一轮结束自动发出 -->
          <button
            v-else
            type="submit"
            class="grid h-8 w-8 shrink-0 place-items-center rounded-full disabled:cursor-default"
            :class="
              canSend
                ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)] hover:bg-[var(--accent-hover)]'
                : 'bg-[color-mix(in_srgb,var(--ec-fg)_12%,transparent)] text-[var(--ec-fg-muted)]'
            "
            aria-label="发送"
            :title="
              canSend
                ? sending
                  ? '点击发送（排队等本轮结束）· ⌘/Ctrl+Enter 插话注入本轮'
                  : '发送消息（Enter）'
                : '先输入内容再发送'
            "
            :disabled="!canSend"
          >
            <ArrowUpIcon class="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  </form>
</template>

<style scoped>
.composer-card {
  background: var(--ec-field);
  border-color: var(--ec-field-border);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
}

.composer-card:focus-within {
  border-color: var(--ec-accent);
}

/* 项目选择器：固定一个窄宽度，长项目名省略号截断，不挤占右侧模型和发送键 */
.ec-workspace-menu {
  display: flex;
  align-items: center;
  width: 96px;
  height: 28px;
}

.ec-workspace-menu :deep(.ui-select) {
  width: 100%;
}

.ec-workspace-menu :deep(.ui-select.ghost.medium .trigger) {
  min-height: 28px;
  padding: 2px 4px;
  font-size: var(--ec-text-meta);
}

/* 比图标按钮多留箭头的位置，名字居中偏左，截断后才认得出来是哪种项目 */
.ec-workspace-menu :deep(.label) {
  gap: 4px;
}

/* 选中的项目名用蓝色，和主色入口一致；占位文案保持灰色，不当成已选 */
.ec-workspace-menu :deep(.ui-select.ghost.medium .trigger) {
  color: var(--ec-accent);
}

.ec-workspace-menu :deep(.ui-select.ghost.medium:not(.disabled) .trigger:hover),
.ec-workspace-menu :deep(.ui-select.ghost.medium.open .trigger) {
  color: var(--ec-accent);
}

.ec-workspace-menu :deep(.label.placeholder) {
  color: var(--text-dim);
}
</style>
