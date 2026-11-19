<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, toRaw, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import type { AgentItem, ModelItem } from '@/api/catalog'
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
  describeRule,
  failureHint,
  formatDateTime,
  formatDuration,
  runStatusLabel,
  validityLabel,
  type ScheduleDraft,
  type ScheduleRun,
  type ScheduledTask
} from '@shared/schedule'
import ScheduleEditor from './components/ScheduleEditor.vue'
import RunDetailDialog from './components/RunDetailDialog.vue'
import TrashIcon from '@/views/chat/components/icons/TrashIcon.vue'
import { loadTaskCatalog } from './catalog'
import { beginScheduledRun, onScheduleChanged, stopScheduledTask } from './runner'
import { scopeRuns, scopeTasks } from './scope'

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
/** 当前空间下的全部目录；任务编辑时作为可选的执行目录。 */
const directories = ref<string[]>([])
const defaultWorkspace = ref('')
const editorOpen = ref(false)
const editorDraft = ref<ScheduleDraft | null>(null)
const saving = ref(false)
const scroller = ref<HTMLElement | null>(null)
/** 正在手动运行：按钮显示 loading，结束后按结果决定跳转。 */
const running = ref(false)
/** 运行详情弹窗当前展示的运行记录。 */
const detailRun = ref<ScheduleRun | null>(null)
const detailOpen = ref(false)
/** 当前空间不存在或没有权限：禁止写入。 */
const spaceMissing = ref(false)
const loadError = ref('')
/** 每次加载递增：身份或空间切换后，旧请求返回时直接丢弃。 */
let loadGeneration = 0
let bootGeneration = 0

const taskId = computed(() => String(route.params.id || ''))
const task = computed(() => tasks.value.find((item) => item.id === taskId.value) || null)
/** 该任务仍在服务端进行中的运行记录。运行状态完全以服务端为准。 */
const activeRun = computed(
  () => runs.value.find((item) => item.taskId === taskId.value && item.status === 'running') || null
)
const isActive = computed(() => Boolean(activeRun.value) || task.value?.lastStatus === 'running')
const timeline = computed(() =>
  runs.value
    .filter((item) => item.taskId === taskId.value)
    .slice()
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
)

let stopWatch: () => void = () => {}

onMounted(() => {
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

watch(timeline, () => {
  void stick()
})

watch(
  () => [session.apiBase, session.apiKey],
  () => {
    // 身份变了，上一个账号的任务和运行记录不能留在页面上。
    loadGeneration += 1
    tasks.value = []
    runs.value = []
    editorOpen.value = false
    editorDraft.value = null
    detailRun.value = null
    detailOpen.value = false
    loadError.value = ''
    spaceMissing.value = false
    if (session.loggedIn) {
      void boot()
    }
  }
)

watch(workspaceId, () => {
  // 空间切换时先清空旧空间的内容，避免加载期间短暂显示上个空间的任务。
  tasks.value = []
  runs.value = []
  editorOpen.value = false
  editorDraft.value = null
  detailRun.value = null
  detailOpen.value = false
  void boot()
})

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
  loadError.value = ''
  if (!spaces.items.some((item) => item.id === workspaceId.value)) {
    spaceMissing.value = true
    tasks.value = []
    runs.value = []
    return
  }
  spaceMissing.value = false
  directories.value = spaces.directories(workspaceId.value)
  await reload()
  if (!current()) return
  await loadCatalog()
  if (!current()) return
  await stick()
}

async function loadCatalog(): Promise<void> {
  if (!session.loggedIn) return
  const generation = bootGeneration
  const catalog = await loadTaskCatalog()
  if (generation !== bootGeneration) return
  agents.value = catalog.agents
  models.value = catalog.models
}

async function reload(): Promise<void> {
  if (!session.loggedIn) return
  const id = workspaceId.value
  if (!id || spaceMissing.value) return
  const generation = ++loadGeneration
  const identity = identityKey()
  const current = (): boolean =>
    generation === loadGeneration && identity === identityKey() && workspaceId.value === id
  try {
    const [taskList, runList] = await Promise.all([listScheduleTasks(id), listScheduleRuns(id)])
    if (!current()) return
    // 后端忽略 workspaceId 时按任务归属兜底；运行记录始终只保留可见任务的。
    const scoped = scopeTasks(taskList, id)
    tasks.value = scoped
    runs.value = scopeRuns(runList, scoped)
    loadError.value = ''
  } catch (err) {
    if (!current()) return
    loadError.value = err instanceof Error ? err.message : '读取任务失败'
  }
}

async function stick(): Promise<void> {
  await nextTick()
  if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight
}

function back(): void {
  void router.push({ name: 'schedules', query: spaceQuery() })
}

function openRecords(): void {
  void router.push({
    name: 'schedules',
    query: { tab: 'runs', task: taskId.value, ...spaceQuery() }
  })
}

/** 跳转时携带当前空间，避免归属丢失。 */
function spaceQuery(): { workspaceId?: string } {
  return workspaceId.value ? { workspaceId: String(workspaceId.value) } : {}
}

async function onRun(): Promise<void> {
  if (!task.value || running.value || spaceMissing.value) return
  const current = task.value
  running.value = true
  try {
    // 只等会话和运行记录建好，立刻进对话页看流式过程。
    const manual = await beginScheduledRun(current)
    void router.push({
      name: 'chat',
      query: {
        conversation: String(manual.conversationId),
        run: manual.run.id,
        ...spaceQuery()
      }
    })
  } catch (err) {
    message.error(err instanceof Error ? err.message : '运行失败')
  } finally {
    running.value = false
  }
}

/** 运行会立刻开一个新会话，先确认一次再执行。 */
function confirmRun(): void {
  if (!task.value || running.value || spaceMissing.value) return
  const current = task.value
  dialog.warning({
    title: '运行任务',
    content: `确定运行「${current.name}」吗？会打开新的对话页并立即执行。`,
    positiveText: '运行',
    negativeText: '取消',
    onPositiveClick: () => onRun()
  })
}

async function onStop(): Promise<void> {
  if (!task.value || spaceMissing.value) return
  const stopped = await stopScheduledTask(task.value.id, activeRun.value?.id)
  if (!stopped) {
    message.error('任务没有在运行')
    return
  }
  await reload()
}

/**
 * 启用/停用时给服务端的下次执行时刻，全部由本机时区计算。
 * 停用和日常任务传空串，表明确实没有后续执行，不让服务端按别的时区补算。
 */
function nextRunAtFor(task: ScheduledTask, enabled: boolean): string {
  if (!enabled || task.kind === 'daily') return ''
  return clientNextRunAt(task.rule, task.anchorDate)
}

async function onToggle(enabled: boolean): Promise<void> {
  if (!task.value || spaceMissing.value) return
  try {
    // 服务端时区未必和本机一致：启用时显式带上本机算出的下次执行时刻。
    await setScheduleTaskEnabled(task.value.id, enabled, nextRunAtFor(task.value, enabled))
    await reload()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '切换失败')
  }
}

function openEdit(): void {
  if (!task.value || spaceMissing.value) return
  const current = task.value
  editorDraft.value = {
    id: current.id,
    workspaceId:
      current.workspaceId && current.workspaceId > 0 ? current.workspaceId : workspaceId.value,
    kind: current.kind,
    name: current.name,
    prompt: current.prompt,
    agentId: current.agentId,
    agentName: current.agentName,
    modelId: current.modelId,
    workspace: current.workspace,
    rule: structuredClone(toRaw(current.rule)),
    enabled: current.enabled
  }
  editorOpen.value = true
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
    await saveScheduleTask(payload, session.clientId)
    editorOpen.value = false
    await reload()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    saving.value = false
  }
}

function confirmRemove(): void {
  if (!task.value || spaceMissing.value) return
  const id = task.value.id
  dialog.warning({
    title: '删除定时任务',
    content: '删除后任务不再执行，此操作无法撤销。',
    positiveText: '删除',
    negativeText: '取消',
    danger: true,
    onPositiveClick: async () => {
      await deleteScheduleTasks([id]).catch(() => undefined)
      back()
    }
  })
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
  void router.push({
    name: 'chat',
    query: {
      conversation: String(run.conversationId),
      ...(run.status === 'waiting' && task.value ? { draft: task.value.prompt } : {}),
      ...spaceQuery()
    }
  })
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col text-[var(--ec-fg)]">
    <header
      class="window-drag flex shrink-0 items-start gap-3 border-b border-[var(--ec-border)] px-5 py-3"
    >
      <button
        type="button"
        class="mt-0.5 rounded-md px-2 py-1 text-sm text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
        @click="back"
      >
        返回
      </button>
      <div v-if="task" class="min-w-0 flex-1">
        <p class="truncate text-base font-semibold">{{ task.name }}</p>
        <p class="mt-1 truncate text-xs text-[var(--ec-fg-muted)]">
          {{ task.agentName || '未命名智能体' }} ·
          {{ task.kind === 'daily' ? '日常任务（手动执行）' : describeRule(task.rule) }}
        </p>
        <p v-if="task.kind !== 'daily'" class="mt-0.5 text-xs text-[var(--ec-fg-muted)]">
          <template v-if="validityLabel(task.rule)">{{ validityLabel(task.rule) }} · </template>
          <template v-if="!task.enabled">已暂停</template>
          <template v-else-if="task.nextRunAt"
            >下次运行 {{ formatDateTime(task.nextRunAt) }}</template
          >
          <template v-else>没有后续执行</template>
        </p>
      </div>
      <div v-if="task" class="flex shrink-0 items-center gap-1">
        <button v-if="running" type="button" class="bar" disabled aria-busy="true" title="正在启动">
          <span class="spinner" aria-hidden="true" />
          运行中
        </button>
        <button
          v-else-if="isActive"
          type="button"
          class="bar"
          :disabled="spaceMissing"
          title="停止这次运行"
          @click="onStop"
        >
          停止
        </button>
        <button v-else type="button" class="bar" :disabled="spaceMissing" @click="confirmRun">
          运行
        </button>
        <button type="button" class="bar" :disabled="spaceMissing" @click="openEdit">编辑</button>
        <button type="button" class="bar" @click="openRecords">运行记录</button>
        <button type="button" class="bar" :disabled="spaceMissing" @click="confirmRemove">
          删除
        </button>
        <UiSwitch
          size="small"
          :value="task.enabled"
          :disabled="spaceMissing"
          @update:value="onToggle"
        />
      </div>
    </header>

    <div ref="scroller" class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <p v-if="spaceMissing" class="py-16 text-center text-sm text-[var(--ec-danger)]">
        工作空间不存在或没有访问权限，请返回主窗口重试
      </p>
      <p v-else-if="loadError" class="py-16 text-center text-sm text-[var(--ec-danger)]">
        {{ loadError }}
      </p>
      <p v-else-if="!task" class="py-16 text-center text-sm text-[var(--ec-fg-muted)]">
        这个定时任务已经删除了
      </p>
      <p
        v-else-if="timeline.length === 0"
        class="py-16 text-center text-sm text-[var(--ec-fg-muted)]"
      >
        还没有运行。可以先运行一次，确认结果再放到计划里。
      </p>
      <ol v-else class="mx-auto max-w-3xl">
        <li v-for="item in timeline" :key="item.id" class="relative pb-6 pl-6">
          <span
            class="absolute top-1.5 left-0 h-2.5 w-2.5 rounded-full"
            :class="
              item.status === 'failed'
                ? 'bg-[var(--ec-danger)]'
                : item.status === 'success'
                  ? 'bg-[var(--ec-success)]'
                  : item.status === 'waiting'
                    ? 'bg-[var(--ec-attention)]'
                    : 'bg-[var(--ec-accent)]'
            "
          />
          <span
            class="rail absolute top-4 left-[4px] h-[calc(100%-0.5rem)] w-px bg-[var(--ec-border)]"
          />
          <div class="flex items-start gap-2">
            <button
              type="button"
              class="min-w-0 flex-1 rounded-md text-left hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)]"
              @click="openRun(item)"
            >
              <span class="flex items-baseline gap-2">
                <span class="text-sm">{{ runStatusLabel(item.status) }}</span>
                <span class="text-xs text-[var(--ec-fg-muted)]">{{
                  formatDateTime(item.startedAt)
                }}</span>
                <span class="text-xs text-[var(--ec-fg-muted)]">
                  {{ item.status === 'running' ? '进行中' : formatDuration(item.durationMs) }}
                </span>
                <span class="text-xs text-[var(--ec-fg-muted)]">{{
                  item.trigger === 'manual' ? '手动' : '计划'
                }}</span>
                <span v-if="item.archived" class="text-xs text-[var(--ec-fg-muted)]">已归档</span>
              </span>
              <span v-if="item.summary" class="mt-1 block text-sm leading-6 whitespace-pre-wrap">{{
                item.summary
              }}</span>
              <span
                v-if="item.error"
                class="mt-1 block text-xs leading-5 text-[var(--ec-danger)]"
                >{{ item.error }}</span
              >
              <span
                v-if="item.error"
                class="mt-1 block text-xs leading-5 text-[var(--ec-fg-muted)]"
              >
                {{ failureHint(item.error) }}
              </span>
            </button>
            <button
              type="button"
              class="del shrink-0"
              :disabled="item.status === 'running'"
              :data-tip="item.status === 'running' ? '正在运行，无法删除' : '删除记录'"
              :aria-label="item.status === 'running' ? '正在运行，无法删除' : '删除这次运行记录'"
              @click="confirmRemoveRun(item)"
            >
              <TrashIcon class="h-3.5 w-3.5" />
            </button>
          </div>
        </li>
      </ol>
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
    <RunDetailDialog
      v-model:show="detailOpen"
      :run="detailRun"
      @open-conversation="openRunConversation"
    />
  </div>
</template>

<style scoped>
li:last-child .rail {
  display: none;
}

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

.bar:disabled {
  opacity: 0.4;
}

/* 运行记录行末的删除图标：平时弱化，悬停变红。 */
.del {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  box-sizing: border-box;
  border-radius: 6px;
  color: var(--ec-fg-muted);
  cursor: pointer;
  transition:
    background 0.12s,
    color 0.12s;
}

.del:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ec-danger) 14%, transparent);
  color: var(--ec-danger);
}

.del:disabled {
  opacity: 0.35;
  cursor: default;
}

.del:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: 2px;
}

/* 悬停提示：只做展示，不接收鼠标。 */
[data-tip]::after {
  content: attr(data-tip);
  position: absolute;
  top: calc(100% + 6px);
  left: 50%;
  z-index: 4000;
  padding: 4px 8px;
  border: 1px solid var(--ec-border);
  border-radius: 6px;
  background: var(--ec-canvas-subtle);
  box-shadow: var(--shadow);
  color: var(--ec-fg);
  font-size: var(--ec-text-meta);
  line-height: 1.3;
  white-space: nowrap;
  opacity: 0;
  transform: translate(-50%, -2px);
  pointer-events: none;
  transition:
    opacity 0.12s,
    transform 0.12s;
}

[data-tip]:hover::after,
[data-tip]:focus-visible::after {
  opacity: 1;
  transform: translate(-50%, 0);
  transition-delay: 0.3s;
}

.bar[aria-busy='true'] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  opacity: 0.7;
}

.spinner {
  width: 10px;
  height: 10px;
  box-sizing: border-box;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: detail-spin 0.7s linear infinite;
}

@keyframes detail-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
