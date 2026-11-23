<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import ChatInput from './ChatInput.vue'
import WorkspaceMenu from './WorkspaceMenu.vue'
import SkillSlashMenu from './SkillSlashMenu.vue'
import type { SelectOption } from '@/components/ui/types'
import type { EditorLineRef } from '@shared/editor'
import { agentLabel, type AgentItem, type ModelItem } from '@/api/catalog'
import {
  applySkillPick,
  filterQuickActions,
  filterSkills,
  findSlashToken,
  removeSlashToken,
  type QuickAction,
  type SkillOption,
  type SlashMenuItem,
  type SlashToken
} from '../skillSlash'

const props = defineProps<{
  agents: AgentItem[]
  agentLocked: boolean
  models: ModelItem[]
  agentId: string
  modelId: number | null
  sending: boolean
  seed?: string
  seedKey?: number
  /** 当前智能体绑定的技能，输入「/」时供选择 */
  skills?: SkillOption[]
  /** 当前目录 */
  workspace?: string
  /** 当前空间下的全部目录 */
  directories?: string[]
  /** 会话中出现过的其他目录 */
  recentWorkspaces?: string[]
  defaultWorkspace?: string
  workspaceNames?: Record<string, string>
}>()

const emit = defineEmits<{
  'update:agentId': [value: string]
  'update:modelId': [value: number]
  send: [text: string]
  stop: []
  /** 点击输入框里的代码引用，交给 ChatView 跳到编辑器 */
  'open-ref': [ref: EditorLineRef]
  /** 选中 /git、/edit 这类快捷功能：打开对应页面 */
  'quick-action': [page: QuickAction['page']]
  /** 菜单刚打开：让上层静默刷新当前智能体绑定的技能（服务端可能刚改过绑定） */
  'refresh-skills': []
  changeWorkspace: [path: string]
  clearWorkspace: []
  createWorkspace: []
}>()

const draft = ref('')

watch(
  () => props.seedKey,
  () => {
    if (props.seed) draft.value = props.seed
  }
)

// 智能体全部由管理员在服务端配置，这里只列服务端返回的可见项。
const agentOptions = computed<SelectOption[]>(() =>
  props.agents
    .filter((agent) => agent.agentId)
    .map((agent) => ({
      label: agent.isDefault ? `${agent.name}（默认）` : agent.name,
      value: agent.agentId,
      avatar: agent.avatar || ''
    }))
)

const currentAgent = computed(
  () => agentOptions.value.find((item) => item.value === props.agentId) || null
)

/** 会话还没选智能体时，服务端会用管理员配置的默认项。 */
const currentLabel = computed(() => agentLabel(props.agents, props.agentId))

const modelOptions = computed<SelectOption[]>(() =>
  props.models.map((model) => ({
    label: model.providerName ? `${model.providerName} / ${model.name}` : model.name,
    value: model.id
  }))
)

function submit(): void {
  const text = draft.value.trim()
  if (!text || props.sending) return
  slashToken.value = null
  emit('send', text)
  draft.value = ''
}

const canSend = computed(() => !!draft.value.trim())

// ---- 「/」选技能 ----
const areaRef = ref<InstanceType<typeof ChatInput> | null>(null)
const slashToken = ref<SlashToken | null>(null)
const slashActive = ref(0)
/** 当前光标在纯文本里的位置；斜杠菜单和技能替换都靠它。 */
const caret = ref(0)
/** Esc 关闭后，同一个 token 不再自动弹出；继续输入或换个位置才恢复。 */
const slashDismissed = ref(false)
/** 选中替换后、光标落位前，忽略 keyup 触发的重算，避免菜单闪回。 */
const slashPicking = ref(false)

const slashItems = computed<SlashMenuItem[]>(() => {
  const token = slashToken.value
  if (!token || slashDismissed.value) return []
  const actions = filterQuickActions(token.query).map<SlashMenuItem>((item) => ({
    kind: 'action',
    name: item.name,
    description: item.description,
    page: item.page
  }))
  const skills = filterSkills(props.skills || [], token.query).map<SlashMenuItem>((item) => ({
    kind: 'skill',
    name: item.name,
    description: item.description
  }))
  return [...actions, ...skills]
})

const skillNames = computed(() => (props.skills || []).map((skill) => skill.name))

/** 当前智能体一共绑定了多少个技能；用来区分「没绑定」和「过滤没命中」。 */
const skillTotal = computed(() => (props.skills || []).length)

const slashOpen = computed(() => slashItems.value.length > 0)

watch(
  () => slashItems.value.length,
  (count) => {
    if (slashActive.value >= count) slashActive.value = Math.max(0, count - 1)
  }
)

function onInput(value: string, pos: number): void {
  draft.value = value
  caret.value = pos
  refreshSlash()
}

function onCaret(pos: number): void {
  caret.value = pos
  refreshSlash()
}

/** 输入、点击、方向键移动光标后重算斜杠 token。 */
function refreshSlash(): void {
  if (slashPicking.value) return
  const token = findSlashToken(draft.value, caret.value)
  const prev = slashToken.value
  // 菜单从关闭变成打开：先让上层刷新一次技能绑定，避免刚在服务端绑好的技能看不到。
  if (token && !prev) emit('refresh-skills')
  if (!token || !prev || token.start !== prev.start || token.query !== prev.query) {
    slashDismissed.value = false
    slashActive.value = 0
  }
  slashToken.value = token
}

function moveSlashActive(delta: number): void {
  const count = slashItems.value.length
  if (!count) return
  slashActive.value = (slashActive.value + delta + count) % count
}

function pickSlash(index: number): void {
  const token = slashToken.value
  const item = slashItems.value[index]
  if (!token || !item) return
  // 快捷功能不插文本：去掉刚输入的 /git，再让上层打开页面。
  if (item.kind === 'action') {
    const result = removeSlashToken(draft.value, token)
    draft.value = result.text
    slashToken.value = null
    slashDismissed.value = false
    slashPicking.value = true
    void nextTick(() => {
      areaRef.value?.setValue(result.text, result.caret)
      slashPicking.value = false
    })
    if (item.page) emit('quick-action', item.page)
    return
  }
  const result = applySkillPick(draft.value, token, item.name)
  draft.value = result.text
  slashToken.value = null
  slashDismissed.value = false
  slashPicking.value = true
  void nextTick(() => {
    areaRef.value?.setValue(result.text, result.caret)
    areaRef.value?.focusAt(result.caret)
    slashPicking.value = false
  })
}

function onKeydown(event: KeyboardEvent): void {
  // 输入法组合中的 Enter 是确认候选词，不能触发发送或选中。
  if (event.isComposing || event.keyCode === 229) return
  const withModifier = event.metaKey || event.ctrlKey
  if (slashOpen.value) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveSlashActive(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveSlashActive(-1)
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      pickSlash(slashActive.value)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      slashDismissed.value = true
      return
    }
  }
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
  <form class="px-4 pt-2 pb-4" @submit.prevent="submit">
    <div class="composer-card relative mx-auto max-w-3xl rounded-2xl border px-3 pt-1 pb-2">
      <SkillSlashMenu
        v-if="slashOpen"
        :items="slashItems"
        :active="slashActive"
        :skill-total="skillTotal"
        @pick="pickSlash"
        @hover="(index) => (slashActive = index)"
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
        @focus="refreshSlash"
        @blur="slashToken = null"
      />
      <div class="mt-1 flex items-center gap-1">
        <div
          v-if="agentLocked"
          class="flex h-8 max-w-48 min-w-0 shrink-0 items-center gap-1.5 px-2.5 text-sm text-[var(--ec-fg)]"
          :title="currentLabel"
        >
          <UiAvatar v-if="currentAgent" :name="currentAgent.label" :image="currentAgent.avatar" />
          <span class="truncate">{{ currentLabel }}</span>
        </div>
        <div v-else class="min-w-0 max-w-48 shrink">
          <UiSelect
            variant="ghost"
            size="medium"
            :model-value="agentId || null"
            :options="agentOptions"
            placeholder="默认智能体"
            @update:model-value="onAgentChange"
          />
        </div>
        <WorkspaceMenu
          class="shrink-0"
          :workspace="props.workspace || ''"
          :directories="props.directories || []"
          :recent-workspaces="props.recentWorkspaces || []"
          :default-workspace="props.defaultWorkspace || ''"
          :workspace-names="props.workspaceNames || {}"
          @change="(path) => emit('changeWorkspace', path)"
          @clear="emit('clearWorkspace')"
          @create="emit('createWorkspace')"
        />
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
        <button
          v-if="sending"
          type="button"
          class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--ec-fg)] text-[var(--ec-canvas)] hover:brightness-110"
          aria-label="停止"
          @click="emit('stop')"
        >
          <span class="h-2.5 w-2.5 rounded-[2px] bg-current" />
        </button>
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
