<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import ChatInput from './ChatInput.vue'
import WorkspaceMenu from './WorkspaceMenu.vue'
import SkillSlashMenu from './SkillSlashMenu.vue'
import type { SelectOption } from '@/components/ui/types'
import type { EditorLineRef } from '@shared/editor'
import { defaultAgentId, type AgentItem, type ModelItem } from '@/api/catalog'
import type { QuickAction, SkillOption } from '../skillSlash'
import { useSkillSlash } from '../useSkillSlash'

const props = defineProps<{
  agents: AgentItem[]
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
  /** 草稿变化：上层按目录记住，切走再回来能接着写 */
  'draft-change': [text: string]
  /** 选中 /git、/edit 这类快捷功能：打开对应页面 */
  'quick-action': [page: QuickAction['page']]
  /** 菜单刚打开：让上层静默刷新当前智能体绑定的技能（服务端可能刚改过绑定） */
  'refresh-skills': []
  changeWorkspace: [path: string]
  clearWorkspace: []
  createWorkspace: []
}>()

const draft = ref(props.seed || '')

watch(draft, (value) => emit('draft-change', value))

watch(
  () => props.seedKey,
  () => {
    // 目录没有草稿时同样要清空，否则上一个目录的内容会留在新目录里。
    draft.value = props.seed || ''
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

/**
 * 当前真正生效的智能体：没选或选中的已不存在时，服务端会退回默认项，
 * 这里用同一个口径，保证图标和名称显示的就是实际执行的智能体。
 */
const effectiveAgentId = computed(() => {
  const id = props.agentId.trim()
  if (id && props.agents.some((agent) => agent.agentId === id)) return id
  return defaultAgentId(props.agents)
})

const modelOptions = computed<SelectOption[]>(() =>
  props.models.map((model) => ({
    label: model.providerName ? `${model.providerName} / ${model.name}` : model.name,
    value: model.id
  }))
)

function submit(): void {
  const text = draft.value.trim()
  // 生成中也可以发：上层会把它排到队尾，等这一轮结束再发。
  if (!text) return
  slash.close()
  emit('send', text)
  draft.value = ''
}

const canSend = computed(() => !!draft.value.trim())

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
  <form class="px-4 pt-2 pb-4" @submit.prevent="submit">
    <div class="composer-card relative mx-auto max-w-3xl rounded-2xl border px-3 pt-1 pb-2">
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
          v-if="sending && !canSend"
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
