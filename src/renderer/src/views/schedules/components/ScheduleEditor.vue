<script setup lang="ts">
import { computed, ref, toRaw, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDateRange from '@/components/ui/UiDateRange.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import WorkspaceDialog from '@/components/WorkspaceDialog.vue'
import type { SelectOption } from '@/components/ui/types'
import { DEFAULT_AGENT_LABEL, isLegacyBuiltinKey } from '@shared/builtinAgent'
import { agentLabel, defaultAgentId, type AgentItem, type ModelItem } from '@/api/catalog'
import { listConversations } from '@/api/conversations'
import { listScheduleTasks } from '@/api/schedules'
import { useSessionStore } from '@/stores/sessionStore'
import { prepareDraft, toLocalInput, type ScheduleDraft, type ScheduleRule } from '@shared/schedule'
import RepeatMenu from './RepeatMenu.vue'

const addDirectory = '__add_directory__'

const props = defineProps<{
  show: boolean
  saving: boolean
  draft: ScheduleDraft | null
  agents: AgentItem[]
  models: ModelItem[]
  /** 系统默认目录，新建目录弹窗里用来固定名称 */
  defaultWorkspace?: string
  /** 当前空间下的目录，优先于从任务/会话里收集的目录 */
  directories?: string[]
}>()

const isDaily = computed(() => props.draft?.kind === 'daily')

const emit = defineEmits<{
  'update:show': [value: boolean]
  save: [draft: ScheduleDraft]
}>()

const session = useSessionStore()
const form = ref<ScheduleDraft | null>(null)
const errorText = ref('')
const knownDirs = ref<string[]>([])
const workspaceDialogOpen = ref(false)
const intervalAmount = ref(1)
const intervalText = ref('1')
const intervalUnit = ref<'minute' | 'hour'>('hour')

// 智能体由管理员在服务端配置，这里只列服务端返回的可见项。
const agentOptions = computed<SelectOption[]>(() =>
  props.agents
    .filter((item) => item.agentId)
    .map((item) => ({ label: item.name, value: item.agentId }))
)

const modelOptions = computed<SelectOption[]>(() => [
  { label: '运行时使用当前模型', value: 0 },
  ...props.models.map((item) => ({
    label: item.providerName ? `${item.providerName} / ${item.name}` : item.name,
    value: item.id
  }))
])

const intervalUnitOptions: SelectOption[] = [
  { label: '小时', value: 'hour' },
  { label: '分钟', value: 'minute' }
]

const workspaceOptions = computed<SelectOption[]>(() => {
  // 系统默认目录固定叫「默认目录」，不和其他目录重名。
  const fallback = (props.defaultWorkspace || '').trim()
  const paths = knownDirs.value.filter((path) => path && path !== fallback)
  const current = form.value?.workspace.trim() || ''
  if (current && current !== fallback && !paths.includes(current)) paths.unshift(current)
  const bases = paths.map((path) => directoryBase(path))
  return [
    { label: '默认目录', value: fallback, title: fallback || '运行时使用当前工作目录' },
    ...paths.map((path, index) => ({
      label: bases.filter((base) => base === bases[index]).length > 1 ? path : bases[index],
      title: path,
      value: path
    })),
    { label: '新增目录', value: addDirectory, divided: paths.length > 0 }
  ]
})

/** 空目录等同于默认目录，下拉里统一显示为默认目录。 */
const workspaceValue = computed(() => form.value?.workspace.trim() || props.defaultWorkspace || '')

const title = computed(() => {
  const prefix = isDaily.value ? '日常任务' : '定时任务'
  return form.value?.id ? `编辑${prefix}` : `新建${prefix}`
})

function cloneDraft(draft: ScheduleDraft): ScheduleDraft {
  return structuredClone(toRaw(draft))
}

const canSave = computed(
  () =>
    Boolean(form.value?.name.trim() && form.value.prompt.trim() && form.value.agentId) &&
    !props.saving
)

watch(
  () => props.show,
  (open) => {
    if (!open || !props.draft) return
    form.value = cloneDraft(props.draft)
    // 旧任务里的 coding-agent / eb_agent_ 是已下线的前端内置智能体；
    // 没有智能体的历史任务也统一补成管理员配置的默认项，否则保存时无法通过校验。
    if (isLegacyBuiltinKey(form.value.agentId) || !form.value.agentId.trim()) {
      form.value.agentId = defaultAgentId(props.agents)
      form.value.agentName = agentLabel(props.agents, form.value.agentId) || DEFAULT_AGENT_LABEL
    }
    readInterval(form.value.rule.intervalMinutes)
    errorText.value = ''
    void loadDirectories()
  }
)

// 账号或服务器变了，之前读到的目录和表单都属于上一个身份，直接收起。
watch(
  () => [session.apiBase, session.apiKey],
  () => {
    knownDirs.value = []
    form.value = null
    errorText.value = ''
    if (props.show) emit('update:show', false)
  }
)

function close(): void {
  if (props.saving) return
  emit('update:show', false)
}

function syncIntervalText(): void {
  intervalText.value = String(intervalAmount.value)
}

function readInterval(minutes: number): void {
  if (minutes >= 60 && minutes % 60 === 0) {
    intervalAmount.value = minutes / 60
    intervalUnit.value = 'hour'
    syncIntervalText()
    return
  }
  intervalAmount.value = Math.max(5, minutes)
  intervalUnit.value = 'minute'
  syncIntervalText()
}

function writeInterval(): void {
  if (!form.value) return
  const amount = Math.max(1, Math.round(Number(intervalAmount.value) || 1))
  if (intervalUnit.value === 'hour') {
    intervalAmount.value = Math.min(168, amount)
    form.value.rule.intervalMinutes = intervalAmount.value * 60
    syncIntervalText()
    return
  }
  intervalAmount.value = Math.min(24 * 60, Math.max(5, amount))
  form.value.rule.intervalMinutes = intervalAmount.value
  syncIntervalText()
}

function onRulePatch(patch: Partial<ScheduleRule>): void {
  if (!form.value) return
  Object.assign(form.value.rule, patch)
  if (patch.repeat === 'once' && !form.value.rule.onceAt) {
    const next = new Date()
    next.setDate(next.getDate() + 1)
    next.setHours(9, 0, 0, 0)
    form.value.rule.onceAt = next.toISOString()
  }
}

function onOnce(value: string): void {
  if (!form.value) return
  form.value.rule.onceAt = value ? new Date(value).toISOString() : ''
}

function onIntervalAmount(value: string): void {
  intervalText.value = value
  const amount = Number(value)
  if (Number.isFinite(amount)) intervalAmount.value = amount
}

function onIntervalUnit(value: string | number | null): void {
  if (value !== 'hour' && value !== 'minute') return
  intervalUnit.value = value
  writeInterval()
}

function onAgent(value: string | number | null): void {
  if (!form.value || typeof value !== 'string') return
  form.value.agentId = value
  form.value.agentName =
    props.agents.find((item) => item.agentId === value)?.name || DEFAULT_AGENT_LABEL
}

function onModel(value: string | number | null): void {
  if (!form.value) return
  const parsed = typeof value === 'number' ? value : Number(value)
  form.value.modelId = Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function directoryBase(path: string): string {
  const parts = path.split(/[/\\]/).filter((part) => part.length > 0)
  return parts[parts.length - 1] || path
}

function rememberDirectory(path: string): void {
  const trimmed = path.trim()
  if (!trimmed || knownDirs.value.includes(trimmed)) return
  knownDirs.value = [...knownDirs.value, trimmed]
}

async function loadDirectories(): Promise<void> {
  const found: string[] = []
  const push = (path: string): void => {
    const trimmed = path.trim()
    if (trimmed && !found.includes(trimmed)) found.push(trimmed)
  }
  // 空间下的目录由空间决定，优先展示；任务/会话里出现过的目录补在后面。
  for (const path of props.directories || []) push(path)
  // 只读取当前空间的任务与对话目录，避免把其他空间的执行目录混进来。
  // 不读本机全局工作目录：它可能是别的空间切换后留下的。
  // 没有空间归属时宁可不查，避免退化成跨空间的全量列表。
  const scope = form.value?.workspaceId
  if (scope) {
    const state = await listScheduleTasks(scope).catch(() => [])
    for (const task of state) push(task.workspace || '')
    if (session.loggedIn) {
      const list = await listConversations(session.clientId, scope).catch(() => [])
      for (const item of list) push(item.workspace || '')
    }
  }
  if (form.value?.workspace) push(form.value.workspace)
  knownDirs.value = found
}

/** 和目录栏共用同一个新建目录弹窗，这里只取路径，不切换当前目录。 */
function pickWorkspace(): void {
  workspaceDialogOpen.value = true
}

function onDirectoryCreated(entry: { path: string }): void {
  if (!form.value) return
  rememberDirectory(entry.path)
  form.value.workspace = entry.path
}

function onWorkspace(value: string | number | null): void {
  if (!form.value || typeof value !== 'string') return
  if (value === addDirectory) {
    void pickWorkspace()
    return
  }
  form.value.workspace = value
}

function submit(): void {
  if (!form.value || !canSave.value) return
  writeInterval()
  try {
    emit('save', prepareDraft(cloneDraft(form.value)))
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '无法保存'
  }
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="title"
    width="44rem"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="emit('update:show', $event)"
  >
    <form v-if="form" class="flex flex-col gap-4" @submit.prevent="submit">
      <label class="block">
        <span class="text-xs text-[var(--ec-fg-muted)]">名称</span>
        <UiField
          v-model="form.name"
          class="mt-1"
          :maxlength="80"
          placeholder="用来区分不同的定时任务"
        />
      </label>

      <div>
        <span class="text-xs text-[var(--ec-fg-muted)]">提示词</span>
        <div class="mt-1 overflow-hidden rounded-md border border-[var(--ec-border)]">
          <UiTextarea
            v-model="form.prompt"
            :rows="6"
            :maxlength="8000"
            :bordered="false"
            placeholder="描述任务目标和输出要求"
          />
          <div class="flex items-center gap-2 border-t border-[var(--ec-border)] px-2 py-2">
            <div class="min-w-0 flex-1">
              <UiSelect
                size="small"
                :model-value="form.agentId || null"
                :options="agentOptions"
                placeholder="选择智能体"
                @update:model-value="onAgent"
              />
            </div>
            <div class="min-w-0 flex-1">
              <UiSelect
                size="small"
                :model-value="form.modelId || 0"
                :options="modelOptions"
                placeholder="模型"
                @update:model-value="onModel"
              />
            </div>
            <div
              class="min-w-0 flex-1"
              :title="form.workspace || '默认目录：运行时使用当前工作目录'"
            >
              <UiSelect
                size="small"
                :model-value="workspaceValue"
                :options="workspaceOptions"
                placeholder="默认目录"
                @update:model-value="onWorkspace"
              />
            </div>
          </div>
        </div>
      </div>

      <div v-if="!isDaily" class="flex flex-col gap-1">
        <div class="flex items-center gap-3">
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">重复</span>
            <RepeatMenu
              class="min-w-0 flex-1"
              :repeat="form.rule.repeat"
              :weekdays="form.rule.weekdays"
              :month-days="form.rule.monthDays"
              :month="form.rule.month"
              :day="form.rule.day"
              @patch="onRulePatch"
            />
          </div>
          <div
            v-if="form.rule.repeat !== 'once'"
            class="flex min-w-0 flex-[1.4] items-center gap-2"
          >
            <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">有效期</span>
            <UiDateRange
              v-model:start="form.rule.startDate"
              v-model:end="form.rule.endDate"
              class="min-w-0 flex-1"
            />
          </div>
          <div v-if="form.rule.repeat === 'interval'" class="flex shrink-0 items-center gap-2">
            <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">间隔</span>
            <span class="text-sm">每</span>
            <div class="w-16">
              <UiField
                type="number"
                :min="1"
                :model-value="intervalText"
                @update:model-value="onIntervalAmount"
                @change="writeInterval"
              />
            </div>
            <div class="w-24">
              <UiSelect
                :model-value="intervalUnit"
                :options="intervalUnitOptions"
                @update:model-value="onIntervalUnit"
              />
            </div>
          </div>
          <label v-else class="flex shrink-0 items-center gap-2">
            <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">时间</span>
            <UiField
              v-if="form.rule.repeat === 'once'"
              class="w-48"
              type="datetime-local"
              :model-value="toLocalInput(form.rule.onceAt)"
              @update:model-value="onOnce"
            />
            <UiField v-else v-model="form.rule.time" class="w-32" type="time" />
          </label>
        </div>
        <p v-if="form.rule.repeat === 'interval'" class="text-xs text-[var(--ec-fg-muted)]">
          保存后从现在起算，最短 5 分钟。
        </p>
        <p v-if="form.rule.repeat === 'biweekly'" class="text-xs text-[var(--ec-fg-muted)]">
          以开始日期所在周为第一周，之后每隔一周执行。没填开始日期时从本周算起。
        </p>
        <p v-if="form.rule.repeat === 'monthly'" class="text-xs text-[var(--ec-fg-muted)]">
          没有这一天的月份会跳过。
        </p>
      </div>
      <p v-else class="text-xs text-[var(--ec-fg-muted)]">
        日常任务不会自动执行，只能由创建人手动运行。
      </p>

      <p v-if="errorText" class="text-sm text-[var(--ec-danger)]">{{ errorText }}</p>
    </form>
    <template #footer>
      <UiButton :disabled="saving" @click="close">取消</UiButton>
      <UiButton type="primary" :loading="saving" :disabled="!canSave" @click="submit"
        >确定</UiButton
      >
    </template>
  </UiDialog>
  <WorkspaceDialog
    v-model:show="workspaceDialogOpen"
    :default-workspace="props.defaultWorkspace || ''"
    @created="onDirectoryCreated"
  />
</template>
