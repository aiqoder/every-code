<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, toRaw, watch } from 'vue'
import { useRoute } from 'vue-router'
import UiMenu from '@/components/ui/UiMenu.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import { type AgentItem, type ModelItem } from '@/api/catalog'
import {
  deleteScheduleRuns,
  deleteScheduleTasks,
  listScheduleRuns,
  listScheduleTasks,
  saveScheduleTask,
  setScheduleTaskEnabled
} from '@/api/schedules'
import { routeWorkspaceId } from '@/api/workspaces'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import {
  clientNextRunAt,
  type LegacyScheduleRead,
  type ScheduleDraft,
  type ScheduleRun,
  type ScheduledTask,
  type TaskKind
} from '@shared/schedule'
import { loadTaskCatalog } from './catalog'
import { modelCatalogRevision } from '@/lib/modelCatalog'
import { readLegacySummary, type LegacyImportResult } from './legacyMigration'
import { scopeRuns, scopeTasks } from './scope'
import ScheduleEditor from './components/ScheduleEditor.vue'
import LegacyImportDialog from './components/LegacyImportDialog.vue'
import TemplatePicker from './components/TemplatePicker.vue'
import TaskDetailPanel from './components/TaskDetailPanel.vue'
import RunDetailDialog from './components/RunDetailDialog.vue'
import { beginScheduledRun, onScheduleChanged, stopScheduledTask } from './runner'
import { draftFromTemplate, type ScheduleTemplate } from './templates'

/**
 * 任务页签的正文：左任务列表 + 右任务详情。
 *
 * 它只作为主区域的一个页签内容存在（和编辑器 / Git 同级），不占整页、不自己跳路由。
 * 需要「去对话里继续」的动作（新建并让智能体补全、手动运行、跳转运行会话）
 * 通过 open-chat 交给宿主：由宿主切回对话页签并带上对应 query。
 */
type KindTab = TaskKind

const props = defineProps<{
  /** 深链接带进来的任务 id：列表加载完成后自动选中。 */
  initialTaskId?: string
}>()

const emit = defineEmits<{
  'open-chat': [
    query: {
      draft?: string
      conversation?: string
      run?: string
      workspaceId?: string
      ungrouped?: string
    }
  ]
}>()

const session = useSessionStore()
const spaces = useWorkspaceStore()
const route = useRoute()
const dialog = useDialog()
const message = useMessage()

/** 路由里的分组 ID；没有表示未分组作用域。 */
const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))
/** 任务归属作用域：分组用其 id，未分组按服务端约定用 0。 */
const scopeId = computed(() => workspaceId.value ?? 0)
const tasks = ref<ScheduledTask[]>([])
const runs = ref<ScheduleRun[]>([])
const agents = ref<AgentItem[]>([])
const models = ref<ModelItem[]>([])
const workspace = ref('')
/** 当前空间下的全部目录；旧任务导入时用来识别执行目录。 */
const directories = ref<string[]>([])
const kindTab = ref<KindTab>('daily')
const selectedTaskId = ref('')
const editorOpen = ref(false)
const templateOpen = ref(false)
const saving = ref(false)
const editorDraft = ref<ScheduleDraft | null>(null)
const loadError = ref('')
/** 正在手动运行的任务 id：按钮显示 loading，结束后按结果决定跳转。 */
const runningId = ref('')
/** 运行详情弹窗当前展示的运行记录。 */
const detailRun = ref<ScheduleRun | null>(null)
const detailOpen = ref(false)
/** 当前空间不存在或没有权限：禁止写入，避免任务掉进无归属的状态。 */
const spaceMissing = ref(false)
/** 本机旧版本任务摘要：只读，用户明确点「导入旧任务」才会上传。 */
const legacy = ref<LegacyScheduleRead | null>(null)
const legacyOpen = ref(false)
/** 本次打开任务页已经导入过且没有失败项时不再重复提示。 */
const legacyDismissed = ref(false)
/** 每次加载递增：身份或空间切换后，旧请求返回时直接丢弃。 */
let loadGeneration = 0
let bootGeneration = 0
/** 模型目录拉取序号：并发拉取时只接受最后一次发起的结果。 */
let modelFetchSeq = 0

const kindTabs: { id: KindTab; label: string }[] = [
  { id: 'daily', label: '待办任务' },
  { id: 'scheduled', label: '定时任务' }
]

const kindCounts = computed<Record<KindTab, number>>(() => ({
  daily: tasks.value.filter((item) => item.kind === 'daily').length,
  scheduled: tasks.value.filter((item) => item.kind === 'scheduled').length
}))

const createOptions = [
  { label: '手动新建', key: 'manual' },
  { label: '从任务新建', key: 'chat' },
  { label: '从模版新建', key: 'template' }
]

/** 当前分组下的任务名称列表。 */
const shownTasks = computed(() => {
  return tasks.value
    .filter((item) => item.kind === kindTab.value)
    .slice()
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      if (a.kind === 'daily' || b.kind === 'daily') return 0
      return (a.nextRunAt || '9999').localeCompare(b.nextRunAt || '9999')
    })
})

/** 当前选中的任务。 */
const currentTask = computed(
  () => tasks.value.find((item) => item.id === selectedTaskId.value) || null
)

/** 当前作用域名称，导入确认里用来明确目标。 */
const spaceName = computed(() =>
  workspaceId.value
    ? spaces.items.find((item) => item.id === workspaceId.value)?.name || ''
    : '未分组'
)

/** 跳转对话时携带当前作用域：分组带 workspaceId，未分组显式带 ungrouped=1。 */
function scopeQuery(): { workspaceId?: string; ungrouped?: string } {
  return workspaceId.value ? { workspaceId: String(workspaceId.value) } : { ungrouped: '1' }
}

/** 当前选中任务的运行记录（详情面板用）。 */
const currentRuns = computed(() =>
  runs.value
    .filter((item) => item.taskId === selectedTaskId.value)
    .slice()
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
)

let stopWatch: () => void = () => {}

onMounted(() => {
  if (props.initialTaskId) selectedTaskId.value = props.initialTaskId
  void boot()
  stopWatch = onScheduleChanged(() => {
    void reload()
  })
})

onUnmounted(() => {
  bootGeneration += 1
  loadGeneration += 1
  stopWatch()
})

watch(
  () => props.initialTaskId,
  (id) => {
    if (id) selectedTaskId.value = id
  }
)

watch(
  () => [session.apiBase, session.apiKey],
  () => {
    // 身份变了，上一个账号的任务和运行记录不能留在页面上。
    loadGeneration += 1
    tasks.value = []
    runs.value = []
    selectedTaskId.value = ''
    detailRun.value = null
    detailOpen.value = false
    editorOpen.value = false
    editorDraft.value = null
    workspace.value = ''
    loadError.value = ''
    spaceMissing.value = false
    legacy.value = null
    legacyOpen.value = false
    legacyDismissed.value = false
    if (session.loggedIn) void boot()
  }
)

watch(workspaceId, () => {
  // 空间切换时先清空旧空间的任务，避免加载期间或失败时显示上个空间的内容。
  selectedTaskId.value = ''
  tasks.value = []
  runs.value = []
  detailRun.value = null
  detailOpen.value = false
  editorOpen.value = false
  editorDraft.value = null
  loadError.value = ''
  spaceMissing.value = false
  legacy.value = null
  legacyOpen.value = false
  legacyDismissed.value = false
  void boot()
})

/** 判断异步结果是否仍然属于发起时的身份与空间。 */
function identityKey(): string {
  return `${session.apiBase}|${session.apiKey}|${session.clientId}`
}

/**
 * 模型目录被改过（设置弹窗里增删了供应商/模型）：只重拉目录，不动任务列表。
 * 否则编辑器里的模型下拉会停在旧数据上。
 */
watch(modelCatalogRevision(), () => {
  if (!session.loggedIn) return
  // 多次目录变更会并发拉取，只接受最后一次的结果，避免旧快照盖掉新模型。
  const seq = ++modelFetchSeq
  void loadTaskCatalog().then((catalog) => {
    if (seq !== modelFetchSeq) return
    agents.value = catalog.agents
    models.value = catalog.models
  })
})

async function boot(): Promise<void> {
  const generation = ++bootGeneration
  const current = (): boolean => generation === bootGeneration
  if (!session.loggedIn) {
    loadError.value = '登录后才能使用任务功能'
    return
  }
  await spaces.load().catch(() => undefined)
  if (!current()) return
  if (spaces.error) {
    // 空间列表读取失败不代表空间不存在，保留任务列表并提示错误。
    loadError.value = spaces.error
    return
  }
  // 分组作用域要确认分组还存在；未分组（0）不依赖任何分组记录。
  if (workspaceId.value && !spaces.items.some((item) => item.id === workspaceId.value)) {
    spaceMissing.value = true
    tasks.value = []
    runs.value = []
    loadError.value = '分组不存在或没有访问权限，请在侧栏重新选择目录'
    return
  }
  spaceMissing.value = false
  // 新任务默认落在当前作用域当前选中的执行目录，不读取其他作用域的目录。
  directories.value = workspaceId.value
    ? spaces.directories(workspaceId.value)
    : spaces.ungroupedDirectories()
  workspace.value = workspaceId.value
    ? spaces.currentDirectory(workspaceId.value)
    : spaces.ungroupedCurrentDirectory()
  if (!current()) return
  await reload()
  if (!current()) return
  await loadLegacySummary()
  if (!current()) return
  const catalog = await loadTaskCatalog()
  if (!current()) return
  agents.value = catalog.agents
  models.value = catalog.models
  if (catalog.error && !loadError.value) loadError.value = catalog.error
}

/**
 * 只读取旧版本任务摘要，供页面提示。不会自动上传：
 * 旧任务没有账号归属，必须由用户在当前空间明确点「导入旧任务」。
 */
async function loadLegacySummary(): Promise<void> {
  const payload = await readLegacySummary()
  if (!payload || !payload.fileFound) {
    legacy.value = null
    return
  }
  legacy.value = payload
}

/** 打开导入确认：先展示只读摘要和将导入的条目。 */
function openLegacyImport(): void {
  if (spaceMissing.value) return
  if (!legacy.value?.tasks.length) return
  legacyOpen.value = true
}

async function onLegacyImported(result: LegacyImportResult): Promise<void> {
  if (result.imported > 0 || result.failed > 0) await reload()
  if (result.imported > 0) {
    message.success(`已导入 ${result.imported} 个旧任务，默认为已暂停，确认后再启用`)
  }
  const parts: string[] = []
  if (result.failed > 0) parts.push(`失败 ${result.failed} 个，可再次导入重试`)
  if (result.aborted) parts.push('账号已变更，其余任务未导入')
  if (result.skipped > 0) parts.push(`跳过 ${result.skipped} 个不属于当前分组或缺少信息`)
  if (result.duplicate > 0) parts.push(`${result.duplicate} 个当前分组已有同内容任务`)
  if (result.runs > 0) parts.push(`旧运行记录 ${result.runs} 条仍保留在本机 ${result.filePath}`)
  if (parts.length > 0) message.warning(`旧任务导入：${parts.join('；')}`)
  // 全部处理完就不再提示；仍有失败时保留入口，方便重试。
  legacyDismissed.value = result.failed === 0 && !result.aborted
  // 重新读取摘要，已导入的条目在下次打开时仍可看到但不会再上传。
  await loadLegacySummary()
}

async function reload(): Promise<void> {
  if (!session.loggedIn) {
    loadError.value = '登录后才能使用任务功能'
    return
  }
  const id = scopeId.value
  if (spaceMissing.value) return
  const generation = ++loadGeneration
  const identity = identityKey()
  const current = (): boolean =>
    generation === loadGeneration && identity === identityKey() && scopeId.value === id
  loadError.value = ''
  try {
    const [taskList, runList] = await Promise.all([listScheduleTasks(id), listScheduleRuns(id)])
    if (!current()) return
    // 未分组任务不区分空间，还要按 clientId 挡掉同一账号其他电脑的任务。
    const scoped = scopeTasks(taskList, id, session.clientId)
    tasks.value = scoped
    runs.value = scopeRuns(runList, scoped)
  } catch (err) {
    if (!current()) return
    loadError.value = err instanceof Error ? err.message : '读取任务失败'
  }
}

/** 新建任务默认不指定智能体：留空即跟随管理员默认，和聊天不选智能体一致。 */
function defaultAgentDraft(): { agentId: string; agentName: string } {
  return { agentId: '', agentName: '' }
}

function rememberedModel(): number | null {
  const parsed = Number(localStorage.getItem('everycode.modelId'))
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function openManual(): void {
  if (spaceMissing.value) return
  const agent = defaultAgentDraft()
  editorDraft.value = {
    workspaceId: scopeId.value,
    kind: kindTab.value,
    name: '',
    prompt: '',
    agentId: agent.agentId,
    agentName: agent.agentName,
    modelId: rememberedModel(),
    workspace: workspace.value,
    enabled: true,
    rule: {
      repeat: 'daily',
      intervalMinutes: 60,
      time: '09:00',
      onceAt: '',
      weekdays: [1, 2, 3, 4, 5],
      monthDays: [1],
      month: 1,
      day: 1,
      startDate: '',
      endDate: ''
    }
  }
  editorOpen.value = true
}

function openTemplate(template: ScheduleTemplate): void {
  if (spaceMissing.value) return
  templateOpen.value = false
  const agent = defaultAgentDraft()
  editorDraft.value = draftFromTemplate(template, {
    kind: 'scheduled',
    workspaceId: scopeId.value,
    ...agent,
    modelId: rememberedModel(),
    workspace: workspace.value
  })
  editorOpen.value = true
}

function openEdit(task: ScheduledTask): void {
  if (spaceMissing.value) return
  editorDraft.value = {
    workspaceId: task.workspaceId && task.workspaceId > 0 ? task.workspaceId : scopeId.value,
    kind: task.kind,
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    agentId: task.agentId,
    agentName: task.agentName,
    modelId: task.modelId,
    workspace: task.workspace,
    rule: structuredClone(toRaw(task.rule)),
    enabled: task.enabled
  }
  editorOpen.value = true
}

function onCreate(key: string | number): void {
  if (spaceMissing.value) return
  if (key === 'manual') openManual()
  if (key === 'template') templateOpen.value = true
  if (key === 'chat') {
    const prompt = kindTab.value === 'daily' ? '帮我创建一个待办任务：' : '帮我创建一个定时任务：'
    emit('open-chat', { draft: prompt, ...scopeQuery() })
  }
}

async function onSave(draft: ScheduleDraft): Promise<void> {
  if (spaceMissing.value) return
  saving.value = true
  try {
    // 旧草稿没有 workspaceId 时落到当前作用域（未分组为 0），避免保存成全局任务。
    const payload =
      draft.workspaceId === undefined ? { ...draft, workspaceId: scopeId.value } : draft
    const saved = await saveScheduleTask(payload, session.clientId)
    editorOpen.value = false
    await reload()
    selectedTaskId.value = saved.id
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    saving.value = false
  }
}

/**
 * 启用/停用时给服务端的下次执行时刻，全部由本机时区计算。
 * 停用和待办任务传空串，表明确实没有后续执行，不让服务端按别的时区补算。
 */
function nextRunAtFor(task: ScheduledTask, enabled: boolean): string {
  if (!enabled || task.kind === 'daily') return ''
  return clientNextRunAt(task.rule, task.anchorDate)
}

async function onToggle(task: ScheduledTask, enabled: boolean): Promise<void> {
  if (spaceMissing.value) return
  try {
    // 服务端时区未必和本机一致：启用时显式带上本机算出的下次执行时刻。
    await setScheduleTaskEnabled(task.id, enabled, nextRunAtFor(task, enabled))
    await reload()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '切换失败')
  }
}

async function onRun(task: ScheduledTask): Promise<void> {
  if (runningId.value || spaceMissing.value) return
  runningId.value = task.id
  try {
    // 只等会话和运行记录建好，立刻进对话页看流式过程。
    const manual = await beginScheduledRun(task)
    emit('open-chat', {
      conversation: String(manual.conversationId),
      run: manual.run.id,
      ...scopeQuery()
    })
  } catch (err) {
    message.error(err instanceof Error ? err.message : '运行失败')
  } finally {
    runningId.value = ''
  }
}

/** 运行会立刻开一个新会话，先确认一次再执行。 */
function confirmRun(task: ScheduledTask): void {
  if (runningId.value || spaceMissing.value) return
  dialog.warning({
    title: '运行任务',
    content: `确定运行「${task.name}」吗？会打开新的对话页并立即执行。`,
    positiveText: '运行',
    negativeText: '取消',
    onPositiveClick: () => onRun(task)
  })
}

async function onStop(task: ScheduledTask, runId: string | null): Promise<void> {
  if (spaceMissing.value) return
  const stopped = await stopScheduledTask(task.id, runId || undefined)
  if (!stopped) {
    message.error('任务没有在运行')
    return
  }
  await reload()
}

function confirmRemove(task: ScheduledTask): void {
  if (spaceMissing.value) return
  dialog.warning({
    title: '删除任务',
    content: '删除后任务不再执行，此操作无法撤销。',
    positiveText: '删除',
    negativeText: '取消',
    danger: true,
    onPositiveClick: async () => {
      await deleteScheduleTasks([task.id]).catch((err: unknown) => {
        message.error(err instanceof Error ? err.message : '删除失败')
      })
      if (selectedTaskId.value === task.id) selectedTaskId.value = ''
      await reload()
    }
  })
}

function switchKind(kind: KindTab): void {
  kindTab.value = kind
  selectedTaskId.value = ''
}

function selectTask(task: ScheduledTask): void {
  selectedTaskId.value = selectedTaskId.value === task.id ? '' : task.id
}

function openRun(run: ScheduleRun): void {
  detailRun.value = run
  detailOpen.value = true
}

/** 删除单条运行记录：直接从服务端删掉，不可恢复。 */
function confirmRemoveRun(run: ScheduleRun): void {
  if (spaceMissing.value) return
  if (run.status === 'running') {
    message.error('这次运行还没结束，先停止再删除')
    return
  }
  dialog.warning({
    title: '删除运行记录',
    content: '删除后这条记录会从服务端移除，无法恢复。',
    positiveText: '删除',
    negativeText: '取消',
    danger: true,
    onPositiveClick: async () => {
      await deleteScheduleRuns([run.id])
      if (detailRun.value?.id === run.id) detailOpen.value = false
      await reload()
    }
  })
}

/** 运行详情弹窗里点「跳转至会话」。 */
function openRunConversation(run: ScheduleRun): void {
  if (!run.conversationId) return
  const task = tasks.value.find((item) => item.id === run.taskId)
  emit('open-chat', {
    conversation: String(run.conversationId),
    ...(run.status === 'waiting' && task ? { draft: task.prompt } : {}),
    ...scopeQuery()
  })
}
</script>

<template>
  <!-- 区块: 任务页签 · .schedule-panel -->
  <div class="schedule-panel flex h-full min-h-0 w-full text-[var(--ec-fg)]">
    <!-- 区块: 任务列表栏 · .schedule-listcol -->
    <section
      class="schedule-listcol flex w-[288px] shrink-0 flex-col border-r border-[var(--ec-border)]"
    >
      <!-- 区块: 任务列表头 · .schedule-head -->
      <div
        class="schedule-head flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-2"
      >
        <div class="flex min-w-0 flex-1 items-center gap-0.5" role="tablist" aria-label="任务分类">
          <button
            v-for="item in kindTabs"
            :key="item.id"
            type="button"
            role="tab"
            class="flex h-8 min-w-0 items-center gap-1 rounded-md px-2 text-[13px] transition-colors"
            :class="
              kindTab === item.id
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
                : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)] hover:text-[var(--ec-fg)]'
            "
            :aria-selected="kindTab === item.id"
            @click="switchKind(item.id)"
          >
            <span class="truncate">{{ item.label }}</span>
            <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{
              kindCounts[item.id]
            }}</span>
          </button>
        </div>
        <!-- 区块: 新建按钮组 · .schedule-create -->
        <div class="schedule-create inline-flex shrink-0 overflow-hidden rounded-md">
          <button
            type="button"
            class="schedule-create__main flex h-7 items-center px-2.5 text-xs disabled:opacity-50"
            :disabled="spaceMissing"
            @click="openManual"
          >
            新建
          </button>
          <UiMenu :options="createOptions" @select="onCreate">
            <button
              type="button"
              class="schedule-create__more flex h-7 items-center border-l border-white/25 px-1.5 text-xs disabled:opacity-50"
              :disabled="spaceMissing"
              aria-label="更多创建方式"
              title="更多创建方式"
            >
              ▾
            </button>
          </UiMenu>
        </div>
      </div>
      <div class="schedule-task-list min-h-0 flex-1 overflow-auto p-2">
        <div
          v-if="legacy?.tasks.length && !legacyDismissed && !spaceMissing"
          class="legacy mb-2 rounded-md px-2.5 py-2"
        >
          <p class="text-xs leading-5">
            发现旧版本任务 {{ legacy.tasks.length }} 个（本机
            <span class="path">{{ legacy.filePath }}</span>
            ）
          </p>
          <p class="mt-0.5 text-[11px] leading-4 text-[var(--ec-fg-muted)]">
            只会导入属于{{
              workspaceId ? '当前分组' : '当前未分组目录'
            }}的任务，默认暂停；原文件不会被修改。
          </p>
          <button type="button" class="legacy-btn mt-1.5" @click="openLegacyImport">
            导入旧任务
          </button>
        </div>
        <p v-if="loadError" class="px-2 py-8 text-center text-xs leading-5 text-[var(--ec-danger)]">
          {{ loadError }}
        </p>
        <p
          v-else-if="shownTasks.length === 0"
          class="px-2 py-8 text-center text-xs leading-5 text-[var(--ec-fg-muted)]"
        >
          还没有{{ kindTab === 'daily' ? '待办任务' : '定时任务' }}<br />点右上角「新建」开始
        </p>
        <button
          v-for="item in shownTasks"
          v-else
          :key="item.id"
          type="button"
          class="schedule-task-row flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left"
          :class="
            selectedTaskId === item.id
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]'
              : 'hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)]'
          "
          @click="selectTask(item)"
        >
          <span class="flex min-w-0 items-center gap-2">
            <span class="min-w-0 flex-1 truncate text-sm">{{ item.name }}</span>
            <span
              v-if="item.kind === 'scheduled' && item.lastStatus === 'failed'"
              class="shrink-0 text-xs text-[var(--ec-danger)]"
              >失败</span
            >
            <span
              v-else-if="item.lastStatus === 'running'"
              class="shrink-0 text-xs text-[var(--ec-accent)]"
              >运行中</span
            >
            <span
              v-else-if="item.lastStatus === 'waiting'"
              class="shrink-0 text-xs text-[var(--ec-attention)]"
              >等待确认</span
            >
            <span
              v-else-if="item.kind === 'scheduled' && !item.enabled"
              class="shrink-0 text-xs text-[var(--ec-fg-muted)]"
              >已暂停</span
            >
          </span>
          <span class="truncate text-xs text-[var(--ec-fg-muted)]">
            {{ item.agentName || '默认智能体' }}
          </span>
        </button>
      </div>
    </section>

    <!-- 区块: 任务详情栏 · .schedule-stage -->
    <section class="schedule-stage flex min-w-0 flex-1 flex-col">
      <TaskDetailPanel
        v-if="currentTask"
        :task="currentTask"
        :runs="currentRuns"
        :pending="runningId === currentTask.id"
        @run="confirmRun(currentTask)"
        @stop="onStop(currentTask, $event)"
        @edit="openEdit(currentTask)"
        @remove="confirmRemove(currentTask)"
        @toggle="onToggle(currentTask, $event)"
        @open-run="openRun"
        @remove-run="confirmRemoveRun"
        @refresh="reload"
      />
      <div v-else class="schedule-empty flex min-h-0 flex-1 items-center justify-center">
        <p class="text-sm text-[var(--ec-fg-muted)]">点击左侧任务名称查看详情</p>
      </div>

      <ScheduleEditor
        v-model:show="editorOpen"
        :saving="saving"
        :draft="editorDraft"
        :agents="agents"
        :models="models"
        @save="onSave"
      />
      <TemplatePicker v-model:show="templateOpen" @pick="openTemplate" />
      <LegacyImportDialog
        v-model:show="legacyOpen"
        :payload="legacy"
        :workspace-id="workspaceId || 0"
        :workspace-path="workspace"
        :workspace-paths="directories"
        :space-name="spaceName"
        :existing="tasks"
        @done="onLegacyImported"
      />
      <RunDetailDialog
        v-model:show="detailOpen"
        :run="detailRun"
        @open-conversation="openRunConversation"
      />
    </section>
  </div>
</template>

<style scoped>
/*
 * 区块: 任务页签 · .schedule-panel —— 左任务列表 + 右详情，整体嵌在主区域 stage 内。
 * 分层：整块用页面级底色（--ec-canvas），左侧列表用更亮一档的 --ec-canvas-subtle，
 * 这样「左栏白 / 中间灰」一眼可分，卡片再压在灰底上浮起来。
 */
.schedule-panel {
  background: var(--ec-canvas);
}

/* 区块: 任务列表栏 · .schedule-listcol —— 比正文亮一档的侧栏底色，和右侧详情分开 */
.schedule-listcol {
  background: var(--ec-canvas-subtle);
}

/* 区块: 任务列表头 · .schedule-head —— 分类页签 + 新建入口，跟随列表栏底色 */
.schedule-head {
  background: var(--ec-canvas-subtle);
}

/* 区块: 新建按钮组 · .schedule-create —— 主操作实心按钮，右侧小箭头展开更多创建方式 */
.schedule-create {
  background: var(--ec-accent);
  color: var(--ec-on-accent);
}

.schedule-create__main:hover:not(:disabled),
.schedule-create__more:hover:not(:disabled) {
  background: color-mix(in srgb, #fff 15%, transparent);
}

/* 区块: 任务详情栏 · .schedule-stage —— 详情底用页面级底色，让白色卡片浮起来 */
.schedule-stage {
  background: var(--ec-canvas);
}

/* 区块: 任务详情空状态 · .schedule-empty */
.schedule-empty {
  color: var(--ec-fg-muted);
}

/* 区块: 任务列表行 · .schedule-task-row —— 选中强调、悬停提亮 */
.schedule-task-row {
  transition: background-color 0.12s ease;
}

/* 旧版本任务提示：非阻塞，放在任务列表顶部。 */
.legacy {
  border: 1px solid color-mix(in srgb, var(--ec-attention) 40%, transparent);
  background: color-mix(in srgb, var(--ec-attention) 10%, transparent);
}

.legacy .path {
  word-break: break-all;
}

.legacy-btn {
  border-radius: 0.375rem;
  border: 1px solid color-mix(in srgb, var(--ec-attention) 55%, transparent);
  padding: 0.125rem 0.5rem;
  color: var(--ec-fg);
  font-size: var(--ec-text-meta);
}

.legacy-btn:hover {
  background: color-mix(in srgb, var(--ec-attention) 18%, transparent);
}
</style>
