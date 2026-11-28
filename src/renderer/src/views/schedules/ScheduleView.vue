<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, toRaw, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import UiMenu from '@/components/ui/UiMenu.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import WorkspaceNav from '@/components/WorkspaceNav.vue'
import { DEFAULT_AGENT_LABEL, type AgentItem, type ModelItem } from '@/api/catalog'
import { resolvePreferredAgent } from '@/lib/preferredAgent'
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
import { readLegacySummary, type LegacyImportResult } from './legacyMigration'
import { scopeRuns, scopeTasks } from './scope'
import ScheduleEditor from './components/ScheduleEditor.vue'
import LegacyImportDialog from './components/LegacyImportDialog.vue'
import TemplatePicker from './components/TemplatePicker.vue'
import TaskDetailPanel from './components/TaskDetailPanel.vue'
import RunDetailDialog from './components/RunDetailDialog.vue'
import { beginScheduledRun, onScheduleChanged, stopScheduledTask } from './runner'
import { draftFromTemplate, type ScheduleTemplate } from './templates'

type KindTab = TaskKind

const session = useSessionStore()
const spaces = useWorkspaceStore()
const route = useRoute()
const router = useRouter()
const dialog = useDialog()
const message = useMessage()

/** 当前工作空间 ID：任务按这个空间隔离，由路由 query 携带。 */
const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))
const tasks = ref<ScheduledTask[]>([])
const runs = ref<ScheduleRun[]>([])
const agents = ref<AgentItem[]>([])
const models = ref<ModelItem[]>([])
const workspace = ref('')
/** 当前空间下的全部目录；新任务默认落在当前选中的目录。 */
const directories = ref<string[]>([])
const defaultWorkspace = ref('')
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

const kindTabs: { id: KindTab; label: string }[] = [
  { id: 'daily', label: '日常任务' },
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

/** 当前空间名称，导入确认里用来明确目标。 */
const spaceName = computed(
  () => spaces.items.find((item) => item.id === workspaceId.value)?.name || ''
)

/** 当前选中任务的运行记录（详情面板用）。 */
const currentRuns = computed(() =>
  runs.value
    .filter((item) => item.taskId === selectedTaskId.value)
    .slice()
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
)

let stopWatch: () => void = () => {}

onMounted(() => {
  applyRoute()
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

watch(
  () => route.query.task,
  () => applyRoute()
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

function applyRoute(): void {
  if (typeof route.query.task === 'string' && route.query.task) {
    selectedTaskId.value = route.query.task
  }
}

/** 判断异步结果是否仍然属于发起时的身份与空间。 */
function identityKey(): string {
  return `${session.apiBase}|${session.apiKey}|${session.clientId}`
}

async function boot(): Promise<void> {
  const generation = ++bootGeneration
  const current = (): boolean => generation === bootGeneration
  // 没有空间 ID 时不发无归属查询，直接回主窗口选择空间。
  if (!workspaceId.value) {
    tasks.value = []
    runs.value = []
    loadError.value = ''
    spaceMissing.value = false
    await router.replace({ name: 'home' })
    return
  }
  if (!session.loggedIn) return
  if (window.api?.loop) {
    defaultWorkspace.value = (await window.api.loop.defaultWorkspace().catch(() => '')) || ''
  }
  await spaces.load().catch(() => undefined)
  if (!current()) return
  if (spaces.error) {
    // 空间列表读取失败不代表空间不存在，保留任务列表并提示错误。
    loadError.value = spaces.error
    return
  }
  if (!spaces.items.some((item) => item.id === workspaceId.value)) {
    spaceMissing.value = true
    tasks.value = []
    runs.value = []
    loadError.value = '工作空间不存在或没有访问权限，请返回主窗口重试'
    return
  }
  spaceMissing.value = false
  // 新任务默认落在当前空间当前选中的执行目录，不读取其他空间的目录。
  directories.value = spaces.directories(workspaceId.value)
  workspace.value = spaces.currentDirectory(workspaceId.value)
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
  if (spaceMissing.value || !workspaceId.value) return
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
  if (result.skipped > 0) parts.push(`跳过 ${result.skipped} 个不属于当前空间或缺少信息`)
  if (result.duplicate > 0) parts.push(`${result.duplicate} 个当前空间已有同内容任务`)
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
  const id = workspaceId.value
  if (!id || spaceMissing.value) return
  const generation = ++loadGeneration
  const identity = identityKey()
  const current = (): boolean =>
    generation === loadGeneration && identity === identityKey() && workspaceId.value === id
  loadError.value = ''
  try {
    const [taskList, runList] = await Promise.all([listScheduleTasks(id), listScheduleRuns(id)])
    if (!current()) return
    // 后端忽略 workspaceId 时按任务归属兜底；运行记录始终只保留可见任务的。
    const scoped = scopeTasks(taskList, id)
    tasks.value = scoped
    runs.value = scopeRuns(runList, scoped)
  } catch (err) {
    if (!current()) return
    loadError.value = err instanceof Error ? err.message : '读取任务失败'
  }
}

function rememberedAgent(): { agentId: string; agentName: string } {
  // 跟随本机默认智能体；它没设或已卸载时退回服务端列表第一项。
  const wanted =
    resolvePreferredAgent(agents.value) || agents.value.find((item) => item.agentId)?.agentId || ''
  const agent = agents.value.find((item) => item.agentId === wanted)
  if (agent) return { agentId: agent.agentId, agentName: agent.name }
  return { agentId: wanted, agentName: DEFAULT_AGENT_LABEL }
}

function rememberedModel(): number | null {
  const parsed = Number(localStorage.getItem('everycode.modelId'))
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function openManual(): void {
  if (spaceMissing.value || !workspaceId.value) return
  const agent = rememberedAgent()
  editorDraft.value = {
    workspaceId: workspaceId.value,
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
  if (spaceMissing.value || !workspaceId.value) return
  templateOpen.value = false
  const agent = rememberedAgent()
  editorDraft.value = draftFromTemplate(template, {
    kind: 'scheduled',
    workspaceId: workspaceId.value,
    ...agent,
    modelId: rememberedModel(),
    workspace: workspace.value
  })
  editorOpen.value = true
}

function openEdit(task: ScheduledTask): void {
  if (spaceMissing.value || !workspaceId.value) return
  editorDraft.value = {
    workspaceId: task.workspaceId && task.workspaceId > 0 ? task.workspaceId : workspaceId.value,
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
  if (spaceMissing.value || !workspaceId.value) return
  if (key === 'manual') openManual()
  if (key === 'template') templateOpen.value = true
  if (key === 'chat') {
    const prompt = kindTab.value === 'daily' ? '帮我创建一个日常任务：' : '帮我创建一个定时任务：'
    void router.push({
      name: 'chat',
      query: {
        draft: prompt,
        ...(workspaceId.value ? { workspaceId: String(workspaceId.value) } : {})
      }
    })
  }
}

async function onSave(draft: ScheduleDraft): Promise<void> {
  if (spaceMissing.value || !workspaceId.value) return
  saving.value = true
  try {
    // 旧草稿没有 workspaceId 时落到当前空间，避免保存成全局任务。
    const payload =
      draft.workspaceId === undefined && workspaceId.value !== undefined
        ? { ...draft, workspaceId: workspaceId.value }
        : draft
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
 * 停用和日常任务传空串，表明确实没有后续执行，不让服务端按别的时区补算。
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
    void router.push({
      name: 'chat',
      query: {
        conversation: String(manual.conversationId),
        run: manual.run.id,
        ...(workspaceId.value ? { workspaceId: String(workspaceId.value) } : {})
      }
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
  if (selectedTaskId.value) void router.replace({ query: { ...route.query, task: task.id } })
  else void router.replace({ query: { ...route.query, task: undefined } })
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
  void router.push({
    name: 'chat',
    query: {
      conversation: String(run.conversationId),
      ...(run.status === 'waiting' && task ? { draft: task.prompt } : {}),
      ...(workspaceId.value ? { workspaceId: String(workspaceId.value) } : {})
    }
  })
}
</script>

<template>
  <div class="flex h-full min-h-0 text-[var(--ec-fg)]">
    <WorkspaceNav active="schedules" />
    <aside class="ec-list flex w-[232px] shrink-0 flex-col border-r border-[var(--ec-border)]">
      <!-- 导航里已经有「任务」，这里只留拖拽区，不再重复标题。 -->
      <div class="window-drag h-1 shrink-0" />
      <nav class="min-h-0 flex-1 overflow-auto px-2 pb-3" aria-label="任务分类">
        <p class="px-2 pb-1 text-[11px] tracking-wide text-[var(--ec-fg-muted)]">类别</p>
        <button
          v-for="item in kindTabs"
          :key="item.id"
          type="button"
          class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm"
          :class="
            kindTab === item.id
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
          "
          :aria-current="kindTab === item.id ? 'page' : undefined"
          @click="switchKind(item.id)"
        >
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
          <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{
            kindCounts[item.id]
          }}</span>
        </button>
      </nav>
    </aside>

    <section class="ec-list flex w-[280px] shrink-0 flex-col border-r border-[var(--ec-border)]">
      <div
        class="window-drag flex h-12 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-3.5"
      >
        <p class="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">
          {{ kindTab === 'daily' ? '日常任务' : '定时任务' }}
        </p>
        <div
          class="inline-flex overflow-hidden rounded-md bg-[var(--ec-accent)] text-[var(--ec-on-accent)]"
        >
          <button
            type="button"
            class="px-3 py-1 text-sm hover:bg-white/15 disabled:opacity-50"
            :disabled="spaceMissing || !workspaceId"
            @click="openManual"
          >
            新建
          </button>
          <UiMenu :options="createOptions" @select="onCreate">
            <button
              type="button"
              class="border-l border-white/30 px-2 py-1 text-sm hover:bg-white/15 disabled:opacity-50"
              :disabled="spaceMissing || !workspaceId"
              aria-label="更多创建方式"
              title="更多创建方式"
            >
              ▾
            </button>
          </UiMenu>
        </div>
      </div>
      <div class="min-h-0 flex-1 overflow-auto p-2">
        <div
          v-if="legacy?.tasks.length && !legacyDismissed && workspaceId && !spaceMissing"
          class="legacy mb-2 rounded-md px-2.5 py-2"
        >
          <p class="text-xs leading-5">
            发现旧版本任务 {{ legacy.tasks.length }} 个（本机
            <span class="path">{{ legacy.filePath }}</span>
            ）
          </p>
          <p class="mt-0.5 text-[11px] leading-4 text-[var(--ec-fg-muted)]">
            只会导入属于当前空间的任务，默认暂停；原文件不会被修改。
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
          还没有{{ kindTab === 'daily' ? '日常任务' : '定时任务' }}<br />点右上角「新建」开始
        </p>
        <button
          v-for="item in shownTasks"
          v-else
          :key="item.id"
          type="button"
          class="flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left"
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
            {{ item.agentName || '未命名智能体' }}
          </span>
        </button>
      </div>
    </section>

    <section class="ec-stage flex min-w-0 flex-1 flex-col">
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
      <!--
        这里不能标 window-drag：这块空白几乎铺满右侧，标记后整片都会变成窗口拖拽区，
        落在它上面的弹窗、下拉、提示条会被系统吞掉鼠标事件，表现为「弹窗点什么都没反应」。
        拖拽窗口交给顶部导航条，本页已有的 window-drag 条幅足够用。
      -->
      <div v-else class="flex min-h-0 flex-1 items-center justify-center">
        <p class="text-sm text-[var(--ec-fg-muted)]">点击左侧任务名称查看详情</p>
      </div>

      <ScheduleEditor
        v-model:show="editorOpen"
        :saving="saving"
        :draft="editorDraft"
        :agents="agents"
        :models="models"
        :default-workspace="defaultWorkspace"
        :directories="directories"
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
.bar {
  border-radius: 0.375rem;
  padding: 0.25rem 0.5rem;
  font-size: var(--ec-text-meta);
  color: var(--ec-fg-muted);
}

.bar:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ec-fg) 8%, transparent);
  color: var(--ec-fg);
}

input[type='checkbox'] {
  accent-color: var(--ec-accent);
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
