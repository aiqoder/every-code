<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import WorkspaceMenu from './WorkspaceMenu.vue'
import SkillSlashMenu from './SkillSlashMenu.vue'
import type { SelectOption } from '@/components/ui/types'
import { agentLabel, type AgentItem, type ModelItem } from '@/api/catalog'
import {
  applySkillPick,
  filterSkills,
  findSlashToken,
  type SkillOption,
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

// ---- 「/」选技能 ----
const areaRef = ref<InstanceType<typeof UiTextarea> | null>(null)
const slashToken = ref<SlashToken | null>(null)
const slashActive = ref(0)
/** Esc 关闭后，同一个 token 不再自动弹出；继续输入或换个位置才恢复。 */
const slashDismissed = ref(false)
/** 选中替换后、光标落位前，忽略 keyup 触发的重算，避免菜单闪回。 */
const slashPicking = ref(false)

const slashItems = computed<SkillOption[]>(() => {
  const token = slashToken.value
  if (!token || slashDismissed.value) return []
  return filterSkills(props.skills || [], token.query)
})

const slashOpen = computed(() => slashItems.value.length > 0)

watch(
  () => slashItems.value.length,
  (count) => {
    if (slashActive.value >= count) slashActive.value = Math.max(0, count - 1)
  }
)

function textareaEl(): HTMLTextAreaElement | null {
  const el = areaRef.value?.$el as HTMLTextAreaElement | undefined
  return el && el.tagName === 'TEXTAREA' ? el : null
}

/** 输入、点击、方向键移动光标后重算斜杠 token。 */
function refreshSlash(): void {
  if (slashPicking.value) return
  const el = textareaEl()
  if (!el || document.activeElement !== el || el.selectionStart !== el.selectionEnd) {
    slashToken.value = null
    return
  }
  const token = findSlashToken(el.value, el.selectionStart)
  const prev = slashToken.value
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

function pickSkill(index: number): void {
  const token = slashToken.value
  const item = slashItems.value[index]
  const el = textareaEl()
  if (!token || !item || !el) return
  const result = applySkillPick(el.value, token, item.name)
  draft.value = result.text
  slashToken.value = null
  slashDismissed.value = false
  slashPicking.value = true
  void nextTick(() => {
    el.focus()
    el.setSelectionRange(result.caret, result.caret)
    slashPicking.value = false
  })
}

function onKeydown(event: KeyboardEvent): void {
  // 输入法组合中的 Enter 是确认候选词，不能触发发送或选中。
  if (event.isComposing || event.keyCode === 229) return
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
      pickSkill(slashActive.value)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      slashDismissed.value = true
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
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
</script>

<template>
  <form class="px-4 pt-2 pb-4" @submit.prevent="submit">
    <div class="composer-card relative mx-auto max-w-3xl rounded-2xl border px-3 pt-1 pb-2">
      <SkillSlashMenu
        v-if="slashOpen"
        :items="slashItems"
        :active="slashActive"
        @pick="pickSkill"
        @hover="(index) => (slashActive = index)"
      />
      <UiTextarea
        ref="areaRef"
        v-model="draft"
        :rows="2"
        :bordered="false"
        placeholder="想干什么就告诉我？输入 / 选择技能"
        class="select-text"
        @keydown="onKeydown"
        @input="refreshSlash"
        @keyup="refreshSlash"
        @click="refreshSlash"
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
            draft.trim()
              ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)] hover:bg-[var(--accent-hover)]'
              : 'bg-[color-mix(in_srgb,var(--ec-fg)_12%,transparent)] text-[var(--ec-fg-muted)]'
          "
          aria-label="发送"
          :disabled="!draft.trim()"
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
