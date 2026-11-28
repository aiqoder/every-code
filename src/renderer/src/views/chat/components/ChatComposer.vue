<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useMessage } from '@/components/ui/feedback'
import ChatInput from './ChatInput.vue'
import SkillSlashMenu from './SkillSlashMenu.vue'
import QuickSendPanel from './QuickSendPanel.vue'
import type { SelectOption } from '@/components/ui/types'
import type { EditorLineRef } from '@shared/editor'
import { defaultAgentId, type AgentItem, type ModelItem } from '@/api/catalog'
import type { ChatAttachmentInput } from '@/api/chat'
import { resolvePreferredAgent } from '@/lib/preferredAgent'
import type { QuickAction, SkillOption } from '../skillSlash'
import { useSkillSlash } from '../useSkillSlash'

const props = defineProps<{
  agents: AgentItem[]
  models: ModelItem[]
  agentId: string
  modelId: number | null
  sending: boolean
  /** 已点停止、等服务端确认的这一小段：按钮切成「正在停止会话…」并禁止再点 */
  stopping?: boolean
  seed?: string
  seedKey?: number
  /** 当前智能体绑定的技能，输入「/」时供选择 */
  skills?: SkillOption[]
}>()

const emit = defineEmits<{
  'update:agentId': [value: string]
  'update:modelId': [value: number]
  send: [text: string, attachments: ChatAttachmentInput[]]
  stop: []
  /** 点击输入框里的代码引用，交给 ChatView 跳到编辑器 */
  'open-ref': [ref: EditorLineRef]
  /** 草稿变化：上层按目录记住，切走再回来能接着写 */
  'draft-change': [text: string]
  /** 选中 /git、/edit 这类快捷功能：打开对应页面 */
  'quick-action': [page: QuickAction['page']]
  /** 菜单刚打开：让上层静默刷新当前智能体绑定的技能（服务端可能刚改过绑定） */
  'refresh-skills': []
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

// 智能体全部来自本机安装包；「默认」是用户设的偏好，没设时第一个可用包就是默认项。
const agentOptions = computed<SelectOption[]>(() => {
  const usable = props.agents.filter((agent) => agent.agentId)
  const preferred = resolvePreferredAgent(usable) || usable[0]?.agentId || ''
  return usable.map((agent) => ({
    label: agent.agentId === preferred ? `${agent.name}（默认）` : agent.name,
    value: agent.agentId,
    avatar: agent.avatar || ''
  }))
})

/**
 * 当前真正生效的智能体：没选或选中的已不存在时，服务端会退回默认项，
 * 这里用同一个口径，保证图标和名称显示的就是实际执行的智能体。
 */
const effectiveAgentId = computed(() => {
  const id = props.agentId.trim()
  if (id && props.agents.some((agent) => agent.agentId === id)) return id
  return resolvePreferredAgent(props.agents) || defaultAgentId(props.agents)
})

const modelOptions = computed<SelectOption[]>(() =>
  props.models.map((model) => ({
    label: model.providerName ? `${model.providerName} / ${model.name}` : model.name,
    value: model.id
  }))
)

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

function submit(): void {
  const text = draft.value.trim()
  if (attachments.value.length && !modelSupportsAttachment.value) {
    message.warning('当前模型不支持附件，换一个支持附件的模型，或先去掉附件')
    return
  }
  // 生成中也可以发：上层会把它排到队尾，等这一轮结束再发。
  // 服务端要求附件必须带正文，所以附件不单独发。
  if (!text) return
  slash.close()
  quickOpen.value = false
  emit('send', text, attachments.value)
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
}

function onCaret(pos: number): void {
  slash.track(pos)
}

function onKeydown(event: KeyboardEvent): void {
  // 输入法组合中的 Enter 是确认候选词，不能触发发送或选中。
  if (event.isComposing || event.keyCode === 229) return
  if (slash.handleKeys(event)) return
  const withModifier = event.metaKey || event.ctrlKey
  // 回车直接发送；Shift+Enter 换行。Cmd/Ctrl+Enter 作为输入法上屏后的显式发送，
  // 避免中文输入法把确认候选词的回车吞掉后还要再按一次。
  if (event.key === 'Enter' && (withModifier || !event.shiftKey)) {
    event.preventDefault()
    submit()
  }
}

function onAgentChange(value: string | number | null): void {
  if (typeof value === 'string') {
    emit('update:agentId', value)
    return
  }
  if (typeof value === 'number') emit('update:agentId', String(value))
}

function onModelChange(value: string | number | null): void {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (Number.isFinite(parsed)) emit('update:modelId', parsed)
}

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
    @submit.prevent="submit"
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
              <svg viewBox="0 0 16 16" class="h-7 w-7" fill="none" aria-hidden="true">
                <path
                  d="M3.5 2h6L12.5 5.6V14h-9V2Z"
                  stroke="currentColor"
                  stroke-width="1.3"
                  stroke-linejoin="round"
                />
                <path
                  d="M9.2 2.2v3.6h3.4"
                  stroke="currentColor"
                  stroke-width="1.3"
                  stroke-linejoin="round"
                />
              </svg>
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
              <svg viewBox="0 0 16 16" class="h-2.5 w-2.5" fill="none" aria-hidden="true">
                <path
                  d="m4 4 8 8M12 4 4 12"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
              </svg>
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
          placeholder="想干什么就告诉我？输入 / 打开快捷功能或选技能"
          class="select-text"
          @keydown="onKeydown"
          @input="onInput"
          @caret="onCaret"
          @open-ref="(ref) => emit('open-ref', ref)"
          @focus="slash.refresh()"
          @blur="slash.close()"
        />
        <div class="mt-1 flex items-center gap-1">
          <div class="min-w-0 max-w-48 shrink">
            <UiSelect
              variant="ghost"
              size="medium"
              :model-value="effectiveAgentId || null"
              :options="agentOptions"
              placeholder="默认智能体"
              @update:model-value="onAgentChange"
            />
          </div>
          <button
            type="button"
            class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
            aria-label="添加图片或文件"
            title="添加图片或文件（也可直接粘贴、拖进来）"
            @click="pickAttachments"
          >
            <svg viewBox="0 0 16 16" class="h-[18px] w-[18px]" fill="none" aria-hidden="true">
              <path
                d="M10.6 7.2 6.4 11.4a2.5 2.5 0 0 1-3.5-3.5l5-5a1.8 1.8 0 0 1 2.5 2.5l-5 5a.9.9 0 0 1-1.3-1.3l4.3-4.3"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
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
            <svg viewBox="0 0 16 16" class="h-[17px] w-[17px]" fill="none" aria-hidden="true">
              <path
                d="M8.6 1.8 4 9.1h3.3L7.2 14.2l4.7-7.4H8.6l0-5Z"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <span class="flex-1" />
          <div class="min-w-0 max-w-48 shrink">
            <UiSelect
              variant="ghost"
              size="medium"
              :model-value="modelId"
              :options="modelOptions"
              placeholder="模型"
              @update:model-value="onModelChange"
            />
          </div>
          <!-- 点了停止先把按钮切成「正在停止会话…」：看得见反馈，也不会被连点重复触发 -->
          <button
            v-if="stopping"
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
                  ? '发送（会排队，等当前这一轮结束）'
                  : '发送消息（Enter）'
                : '先输入内容再发送'
            "
            :disabled="!canSend"
          >
            <svg viewBox="0 0 16 16" class="h-4 w-4" fill="none" aria-hidden="true">
              <path
                d="M8 12.5V3.5M8 3.5 4.5 7M8 3.5 11.5 7"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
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
</style>
