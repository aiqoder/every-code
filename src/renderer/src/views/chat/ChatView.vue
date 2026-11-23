<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  listAgents,
  listModels,
  usableAgentId,
  type AgentItem,
  type ModelItem
} from '@/api/catalog'
import { answerQuestion, streamChat } from '@/api/chat'
import { getAgent } from '@/api/agents'
import type { SkillOption } from './skillSlash'
import { syncInstalledPackages } from '@/views/agents/syncInstalled'
import {
  createConversation,
  deleteConversation,
  getConversation,
  renameConversation,
  revertConversation,
  listConversations,
  type Conversation
} from '@/api/conversations'
import { clientSocketOpened, retainClientSocket, type SocketStatus } from '@/lib/clientSocket'

import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { routeWorkspaceId } from '@/api/workspaces'
import { useDialog, useMessage } from '@/components/ui/feedback'
import WorkspaceDialog from '@/components/WorkspaceDialog.vue'
import { finishScheduledRun, takePendingRun } from '@/views/schedules/runner'
import { applyChatEvent, messagesToTimeline } from './applyEvent'
import ChatComposer from './components/ChatComposer.vue'
import ChatTimeline from './components/ChatTimeline.vue'
import ConversationSidebar from './components/ConversationSidebar.vue'
import DirectorySidebar from './components/DirectorySidebar.vue'
import WorkspaceNav from '@/components/WorkspaceNav.vue'
import RenameDialog from './components/RenameDialog.vue'
import DevOverlay from '@/components/devedit/DevOverlay.vue'
import TerminalPopover from '@/components/terminal/TerminalPopover.vue'
import { useTodoStore } from '@/stores/todoStore'
import { useTerminalStore } from '@/stores/terminalStore'
import { useRunStore } from '@/stores/runStore'
import { setPendingTodoOpen, startTodoReminder, takePendingTodoOpen } from '@/lib/todoReminder'
import { takePendingTerminalOpen, type TerminalOpenIntent } from '@/lib/pendingTerminal'
import { fileService } from '@/lib/fileService'
import type { TodoRef } from '@shared/todo'
import { folderLabel } from '@/lib/workspaceLabel'
import { contextHeader, inlineContexts, mergeContextBlocks } from '@shared/editorSearch'
import type { EditorContextBlock, EditorLineRef } from '@shared/editor'
import { nextId, type QuestionAnswerPayload, type TimelineItem } from './types'

const session = useSessionStore()
const spaces = useWorkspaceStore()
const dialog = useDialog()
const message = useMessage()
const route = useRoute()
const router = useRouter()
const agents = ref<AgentItem[]>([])
const models = ref<ModelItem[]>([])
/** 当前智能体绑定的技能，供输入框「/」选择。 */
const agentSkills = ref<SkillOption[]>([])
const skillsCache = new Map<number, SkillOption[]>()
const conversations = ref<Conversation[]>([])
const activeId = ref<number | null>(null)
const agentId = ref(localStorage.getItem('everycode.agentId') || '')
const modelId = ref<number | null>(numberOrNull(localStorage.getItem('everycode.modelId')))
const workspace = ref('')
const defaultWorkspace = ref('')
/** 当前空间下的本机目录；目录只是空间里的分组，归属由空间决定。 */
const directories = ref<string[]>([])
const workspaceNames = ref<Record<string, string>>({})
const workspaceDialogOpen = ref(false)
const workspaceDialogSeed = ref('')
const workspaceDialogMode = ref<'create' | 'edit'>('create')
const workspaceDialogName = ref('')
const renameTarget = ref<Conversation | null>(null)
const renameOpen = ref(false)
const renaming = ref(false)
const timeline = ref<TimelineItem[]>([])
const sending = ref(false)
const errorText = ref('')
const socketStatus = ref<SocketStatus>('idle')
const scroller = ref<HTMLElement | null>(null)
const composerSeed = ref('')
const composerSeedKey = ref(0)
/** 编辑器选中区域带过来的代码片段，发送时按输入框里的引用筛选后编译。 */
const composerContexts = ref<EditorContextBlock[]>([])
const composerRef = ref<InstanceType<typeof ChatComposer> | null>(null)

/** 开发浮窗：会话顶部「代码编辑器」入口，全屏浮层。 */
const devOverlayShow = ref(false)
const devOverlayRef = ref<InstanceType<typeof DevOverlay> | null>(null)
/** 待办图标在工具条上，也是终端弹窗的锚点：弹窗从它底边往下展开。 */
const todoAnchor = ref<HTMLElement | null>(null)
/** 终端弹窗开关，与待办共用同一个锚点，避免两套定位逻辑。 */
const terminalOpen = ref(false)
/** 从后台小坞点进来的会话：弹窗展开后要直接切到这一页签 */
const terminalOpenSessionId = ref('')
const todoStore = useTodoStore()
const terminalStore = useTerminalStore()
const runStore = useRunStore()
const devDirLabel = computed(() =>
  folderLabel(workspace.value, defaultWorkspace.value, workspaceNames.value[workspace.value] || '')
)

/** 当前目录还活着的终端数，角标提示「这个目录有 shell 在后台」。 */
const terminalBadge = computed(() => terminalStore.countIn(workspace.value))

/**
 * 待办角标：当前目录**还没完成**的条数，和浮窗左栏「共 N 条未完成」同一口径。
 * store 还没拉到数据时先退回服务端给的汇总数，避免首屏是 0。
 */
const todoPendingCount = computed(() => {
  if (!todoStore.loadedOnce) return todoStore.openCount
  const dir = workspace.value
  if (!dir) return todoStore.openCount
  return todoStore.items.filter((item) => !item.done && item.workspace === dir).length
})

const todoBadge = computed(() => {
  const count = todoPendingCount.value
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
})

/** 待办不依赖目录：没选目录也能打开（编辑器区域只是空提示）。 */
function openTodoOverlay(id?: string): void {
  devOverlayShow.value = true
  void nextTick(() => devOverlayRef.value?.openTodo(id))
}

/** 系统通知点进来时，如果不在对话页就先记下 id，回到对话页再补开。 */
/**
 * 后台小坞点了某个正在跑的终端：切到它的目录，再把终端弹窗展开到对应页签。
 * 目录不同时先走一遍正常的切目录流程（会重建会话列表），避免弹窗接错 cwd。
 */
async function openTerminalFromDock(intent: TerminalOpenIntent): Promise<void> {
  if (intent.cwd && directoryKey(intent.cwd) !== directoryKey(workspace.value)) {
    await selectDirectory(intent.cwd)
  }
  terminalOpenSessionId.value = intent.sessionId
  terminalOpen.value = true
}

function onExternalTerminalOpen(event: Event): void {
  const detail = (event as CustomEvent<TerminalOpenIntent>).detail
  if (detail?.sessionId) void openTerminalFromDock(detail)
}

/** 后台指示器（右下角小坞）点某条待办时，直接在当前会话里展开它。 */
function onExternalTodoOpen(event: Event): void {
  const id = (event as CustomEvent<{ id?: string }>).detail?.id
  if (id) openTodoOverlay(id)
}

function openTodoFromNotification(id: string): void {
  if (route.name !== 'chat') {
    setPendingTodoOpen(id)
    return
  }
  openTodoOverlay(id)
}

/** Dock 角标：只看逾期数，归零即清空。 */
watch(
  () => todoStore.counts.overdue,
  (count) => window.api?.todo?.setBadge(count),
  { immediate: true }
)

/** 去处理：把待办文本与关联代码填进输入框，由用户自己回车发送。 */
async function onTodoFill(payload: {
  text: string
  refs: TodoRef[]
  itemId: string
}): Promise<void> {
  const before = new Set(
    composerContexts.value.map((block) => `${block.rel}:${block.from}-${block.to}`)
  )
  const blocks = await buildTodoRefBlocks(payload.refs)
  const merged = mergeContextBlocks(composerContexts.value, blocks)
  composerContexts.value = merged.blocks
  const fresh = merged.blocks
    .filter((block) => !before.has(`${block.rel}:${block.from}-${block.to}`))
    .map(contextHeader)
  const text = fresh.length > 0 ? `${payload.text}\n\n${fresh.join(' ')}` : payload.text
  composerSeed.value = text
  composerSeedKey.value += 1
  devOverlayShow.value = false
  await nextTick()
  composerRef.value?.focus()
  if (merged.dropped > 0) {
    message.warning(`引用已到上限，${merged.dropped} 段没加进去`)
  }
}

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  vue: 'vue',
  go: 'go',
  py: 'python',
  rs: 'rust',
  java: 'java',
  sql: 'sql',
  json: 'json',
  md: 'markdown',
  css: 'css',
  scss: 'scss',
  yaml: 'yaml',
  yml: 'yaml'
}

/** 把待办里的 `文件:行号` 读成代码块，失败就跳过这一条引用。 */
async function buildTodoRefBlocks(refs: TodoRef[]): Promise<EditorContextBlock[]> {
  if (!workspace.value || refs.length === 0) return []
  const blocks: EditorContextBlock[] = []
  for (const ref of refs) {
    try {
      const read = await fileService.readText(workspace.value, ref.rel)
      if (!read.ok || !read.content) continue
      const lines = read.content.split('\n')
      const line = ref.line && ref.line >= 1 && ref.line <= lines.length ? ref.line : 1
      const ext = ref.rel.split('.').pop()?.toLowerCase() || ''
      blocks.push({
        rel: ref.rel,
        name: ref.rel.split('/').pop() || ref.rel,
        language: LANGUAGE_BY_EXT[ext] || 'text',
        from: line,
        to: line,
        text: lines[line - 1] || '',
        dirty: false
      })
    } catch {
      // 文件读不到（删了 / 越界）不影响把待办文字带进对话。
    }
  }
  return blocks
}

/** 头部快捷入口与输入框 /git、/edit 共用：打开浮窗并直接切到对应视图。 */
function onQuickAction(page: 'git' | 'editor'): void {
  if (!workspace.value) {
    message.warning('请先选择目录')
    return
  }
  devOverlayShow.value = true
  void nextTick(() => devOverlayRef.value?.openView(page))
}

/** 关闭浮窗后把焦点还给输入框，接着对话。 */
watch(devOverlayShow, (show) => {
  if (!show) void nextTick(() => composerRef.value?.focus())
})

/** 点击输入框里的 `路径:行号` 引用：打开（或切到）编辑器并落到原位置。 */
async function openEditorAt(ref: EditorLineRef): Promise<void> {
  if (!workspace.value) {
    message.warning('请先选择目录')
    return
  }
  devOverlayShow.value = true
  await nextTick()
  await devOverlayRef.value?.openFile(ref.rel, {
    line: ref.from,
    column: 1,
    toLine: ref.to
  })
}

/** 编辑器「添加到对话」：把 `路径:起止行` 插到输入框光标处，代码块留在内部待发送。 */
function onDevAddContext(blocks: EditorContextBlock[]): void {
  const before = new Set(
    composerContexts.value.map((block) => `${block.rel}:${block.from}-${block.to}`)
  )
  const merged = mergeContextBlocks(composerContexts.value, blocks)
  composerContexts.value = merged.blocks
  const added = merged.blocks.filter(
    (block) => !before.has(`${block.rel}:${block.from}-${block.to}`)
  )
  if (added.length > 0) {
    composerRef.value?.insertText(added.map(contextHeader).join(' '))
  }
  if (merged.dropped > 0) {
    message.warning(`引用已到上限（400 行 / 16000 字），${merged.dropped} 段没加进去`)
  }
}

let releaseSocket: (() => void) | null = null
let abort: AbortController | null = null
const isChat = computed(() => route.name === 'chat')
const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))
const spaceReady = ref(false)
let disposed = false
let bootGeneration = 0
/** 接手的是后台还在跑的会话（不是本组件发起的），跑完要自己刷新一次消息。 */
let adoptedRunId: number | null = null

/** 空间下的全部会话（归属以服务端 workspaceId 为准）。 */
const spaceConversations = computed(() =>
  conversations.value.filter((item) => item.workspaceId === workspaceId.value)
)

/** 归一目录键：空路径等同系统默认目录。 */
function directoryKey(path: string | undefined): string {
  return (path || '').trim() || defaultWorkspace.value.trim()
}

/** 当前目录下的会话；目录只是空间内的分组。 */
const currentConversations = computed(() => {
  const target = directoryKey(workspace.value)
  return spaceConversations.value.filter((item) => directoryKey(item.workspace) === target)
})

/** 会话中出现过的目录，去重后作为最近目录候选 */
const recentWorkspaces = computed(() => {
  const seen = new Set<string>()
  const list: string[] = []
  const fallback = defaultWorkspace.value.trim()
  for (const item of spaceConversations.value) {
    const path = (item.workspace || '').trim()
    // 默认目录在菜单里单独有一项，不重复列出。
    if (!path || path === fallback || seen.has(path) || path === workspace.value.trim()) continue
    seen.add(path)
    list.push(path)
  }
  return list.slice(0, 5)
})

watch(agentId, (value) => localStorage.setItem('everycode.agentId', value))
watch(modelId, (value) => {
  if (value) localStorage.setItem('everycode.modelId', String(value))
})

/** 当前选中的智能体（未选时服务端用默认项，这里同样回落到默认）。 */
const currentAgentDbId = computed(() => {
  const hit =
    agents.value.find((item) => item.agentId === agentId.value) ||
    agents.value.find((item) => item.isDefault) ||
    agents.value[0]
  return hit?.id ?? null
})

watch(
  currentAgentDbId,
  (id) => {
    void loadAgentSkills(id)
  },
  { immediate: true }
)

/** 拉取智能体绑定的技能；结果按智能体缓存，force 时跳过缓存。 */
async function loadAgentSkills(id: number | null, force = false): Promise<void> {
  if (!id) {
    agentSkills.value = []
    return
  }
  const cached = force ? undefined : skillsCache.get(id)
  if (cached) {
    agentSkills.value = cached
    return
  }
  try {
    const detail = await getAgent(id)
    const seen = new Set<string>()
    const list = detail.skills.flatMap((skill) => {
      const name = (skill.name ?? '').trim()
      if (!name || seen.has(name)) return []
      seen.add(name)
      return [{ name, description: (skill.description ?? '').trim() }]
    })
    skillsCache.set(id, list)
    if (currentAgentDbId.value === id) agentSkills.value = list
  } catch {
    // 强制刷新失败时保留现有列表：网络抖动不该让「/」里的技能凭空消失。
    if (!force && currentAgentDbId.value === id) agentSkills.value = []
  }
}

/** 菜单打开时静默刷新一次绑定：控制台改绑定、插件同步后缓存会滞后。 */
let skillsRefreshAt = 0
function onRefreshSkills(): void {
  const now = Date.now()
  if (now - skillsRefreshAt < 2000) return
  skillsRefreshAt = now
  void loadAgentSkills(currentAgentDbId.value, true)
}

let releaseTodoReminder: (() => void) | null = null

onMounted(() => {
  if (session.loggedIn) {
    void initialize()
    void todoStore.load()
  }
  releaseTodoReminder = startTodoReminder((id) => openTodoFromNotification(id))
  window.addEventListener('everycode:open-todo', onExternalTodoOpen)
  window.addEventListener('everycode:open-terminal', onExternalTerminalOpen)
  const pendingTerminal = takePendingTerminalOpen()
  if (pendingTerminal) void openTerminalFromDock(pendingTerminal)
  const pending = takePendingTodoOpen()
  if (pending) void nextTick(() => openTodoOverlay(pending))
})

watch(
  () => [session.apiBase, session.apiKey],
  () => {
    bootGeneration += 1
    abort?.abort()
    abort = null
    sending.value = false
    releaseSocket?.()
    releaseSocket = null
    spaceReady.value = false
    agents.value = []
    models.value = []
    conversations.value = []
    startNew()
    if (session.loggedIn) {
      void initialize()
      void todoStore.load(true)
    }
  }
)

async function initialize(): Promise<void> {
  const generation = ++bootGeneration
  const current = (): boolean => !disposed && generation === bootGeneration
  try {
    // 旧会话深链接先解析服务端归属，不把它误放进当前空间。
    if (!workspaceId.value) {
      const id = Number(route.query.conversation)
      if (Number.isSafeInteger(id) && id > 0) {
        let detail = await getConversation(id)
        if (!current()) return
        if (!detail.workspaceId) {
          await spaces.importLegacy()
          detail = await getConversation(id)
        }
        if (!current()) return
        if (detail.workspaceId) {
          await router.replace({
            name: 'chat',
            query: { ...route.query, workspaceId: String(detail.workspaceId) }
          })
          return
        }
      }
      await router.replace({ name: 'home' })
      return
    }
    await spaces.load()
    if (!current()) return
    if (!spaces.items.some((item) => item.id === workspaceId.value)) {
      errorText.value = '工作空间不存在或没有访问权限，请返回主窗口重试'
      return
    }
    if (window.api?.loop) {
      defaultWorkspace.value = await window.api.loop.defaultWorkspace()
      directories.value = await ensureDirectories()
      workspace.value = await restoreDirectory()
      await refreshWorkspaces()
    }
    if (!current()) return
    spaceReady.value = true
    await boot(generation)
  } catch (err) {
    if (current()) errorText.value = err instanceof Error ? err.message : '打开工作空间失败'
  }
}

onUnmounted(() => {
  disposed = true
  bootGeneration += 1
  releaseSocket?.()
  releaseSocket = null
  window.removeEventListener('everycode:open-todo', onExternalTodoOpen)
  window.removeEventListener('everycode:open-terminal', onExternalTerminalOpen)
  releaseTodoReminder?.()
  releaseTodoReminder = null
  abort?.abort()
})

watch(
  () => [route.query.draft, route.query.conversation, route.query.run],
  () => {
    void applyIntent()
  }
)

function bindSocket(): void {
  releaseSocket?.()
  releaseSocket = retainClientSocket(session.clientId, (status) => {
    socketStatus.value = status
  })
}

async function boot(generation: number): Promise<void> {
  bindSocket()
  errorText.value = ''
  // 插件同步可能改动智能体绑定的技能，缓存整体作废。
  skillsCache.clear()
  const [agentList, modelList, conversationList] = await Promise.all([
    listAgents().catch(() => []),
    listModels().catch(() => []),
    listConversations(session.clientId, workspaceId.value).catch((err: Error) => {
      errorText.value = err.message
      return [] as Conversation[]
    })
  ])
  if (disposed || generation !== bootGeneration) return
  agents.value = agentList
  models.value = modelList
  conversations.value = conversationList.filter((item) => item.workspaceId === workspaceId.value)
  try {
    const synced = await syncInstalledPackages()
    if (synced.error) errorText.value = synced.error
    if (synced.changed) {
      agents.value = await listAgents().catch(() => agents.value)
      await loadAgentSkills(currentAgentDbId.value, true)
    }
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '同步智能体失败'
  }
  if (disposed || generation !== bootGeneration) return
  agentId.value = usableAgentId(agentId.value, agents.value)
  if (!modelId.value && modelList[0]) modelId.value = modelList[0].id
  if (typeof route.query.conversation !== 'string' && route.query.new !== '1') {
    const first = currentConversations.value[0]
    if (first) await openConversation(first.id)
  }
  await applyIntent()
}

async function applyIntent(): Promise<void> {
  if (!spaceReady.value || disposed) return
  const draft = route.query.draft
  const raw = route.query.conversation
  const runId = typeof route.query.run === 'string' ? route.query.run : ''
  const fresh = route.query.new === '1'
  if (typeof draft !== 'string' && typeof raw !== 'string' && !runId && !fresh) return
  if (typeof draft === 'string' && draft) {
    composerSeed.value = draft
    composerSeedKey.value += 1
  }
  const id = typeof raw === 'string' ? Number(raw) : NaN
  const query = { ...route.query }
  delete query.draft
  delete query.conversation
  delete query.run
  delete query.new
  await router.replace({ query })
  // 从任务页侧边栏点「新对话」：清空视图，不自动打开最近的会话。
  if (fresh) startNew()
  if (session.loggedIn && Number.isFinite(id) && id > 0) await openConversation(id)
  // 定时任务手动运行：会话已建好，接着在对话页把这一轮流式跑完。
  if (runId) await resumeScheduledRun(runId)
}

/** 接手定时任务的手动运行，把任务提示词发进会话并实时展示过程。 */
async function resumeScheduledRun(runId: string): Promise<void> {
  const manual = takePendingRun(runId)
  if (!manual) return
  const task = manual.task
  if (task.workspaceId !== workspaceId.value) {
    await finishScheduledRun(manual, { status: 'failed', error: '任务与当前工作空间不匹配' })
    errorText.value = '任务与当前工作空间不匹配'
    return
  }
  activeId.value = manual.conversationId
  agentId.value = task.agentId
  if (task.modelId) modelId.value = task.modelId
  const controller = manual.controller
  abort = controller
  sending.value = true
  const generation = bootGeneration
  errorText.value = ''
  timeline.value.push({ kind: 'user', id: nextId('user'), text: task.prompt })
  await stickToBottom()
  let streamError = ''
  let asked = false
  try {
    if (disposed || generation !== bootGeneration || controller.signal.aborted) {
      throw new DOMException('已停止', 'AbortError')
    }
    await clientSocketOpened()
    if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError')
    await streamChat(
      manual.conversationId,
      { content: task.prompt, agentId: task.agentId, clientId: session.clientId },
      (event) => {
        if (disposed || generation !== bootGeneration || controller.signal.aborted) return
        if (event.type === 'error') streamError = event.error || event.text || '执行失败'
        if (event.type === 'ask_question') asked = true
        timeline.value = applyChatEvent(timeline.value, event)
        void stickToBottom()
      },
      controller.signal
    )
    if (disposed || generation !== bootGeneration) return
    const detail = await getConversation(manual.conversationId).catch(() => null)
    if (disposed || generation !== bootGeneration) return
    if (detail) timeline.value = messagesToTimeline(detail.messages)
    if (streamError) throw new Error(streamError)
    const summary = detail?.messages
      ? [...detail.messages].reverse().find((item) => item.role === 'assistant' && item.content)
          ?.content || ''
      : ''
    if (asked) {
      await finishScheduledRun(manual, {
        status: 'waiting',
        summary: summary || '任务里有需要确认的问题'
      })
    } else {
      await finishScheduledRun(manual, { status: 'success', summary: summary || '任务已完成' })
    }
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    if (asked) {
      await finishScheduledRun(manual, { status: 'waiting', summary: '任务里有需要确认的问题' })
    } else if (err instanceof DOMException && err.name === 'AbortError') {
      await finishScheduledRun(manual, { status: 'failed', error: '已停止' })
      if (!disposed && generation === bootGeneration) {
        timeline.value.push({ kind: 'note', id: nextId('stop'), text: '已停止', tone: 'info' })
      }
    } else {
      const text = err instanceof Error ? err.message : '执行失败'
      await finishScheduledRun(manual, { status: 'failed', error: text })
      if (!disposed && generation === bootGeneration) errorText.value = text
    }
  } finally {
    if (abort === controller) {
      sending.value = false
      abort = null
    }
    if (!disposed && generation === bootGeneration) await stickToBottom()
  }
}

async function selectConversation(id: number): Promise<void> {
  if (sending.value) return
  await openConversation(id)
}

async function createConversationFromNav(workspacePath = ''): Promise<void> {
  if (sending.value) return
  const next = workspacePath.trim()
  if (window.api?.loop) {
    // 未指定目录时落到空间当前目录；指定了目录且与当前不同时切换
    if (!next || next !== workspace.value) {
      try {
        await selectDirectory(next || workspace.value)
      } catch (err) {
        errorText.value = err instanceof Error ? err.message : '切换工作目录失败'
        return
      }
    }
  }
  startNew()
}

async function openConversation(id: number): Promise<void> {
  const generation = bootGeneration
  try {
    const detail = await getConversation(id)
    if (disposed || generation !== bootGeneration) return
    if (detail.workspaceId !== workspaceId.value) {
      throw new Error('此对话不属于当前工作空间，请从对应空间打开')
    }
    activeId.value = id
    timeline.value = messagesToTimeline(detail.messages)
    if (detail.workspace && window.api?.loop) {
      // 打开会话时切到它所在的目录；目录始终属于当前空间。
      const path = await window.api.loop.setWorkspace(detail.workspace)
      if (disposed || generation !== bootGeneration) return
      directoryTouched(path, detail.workspace)
    }
    await stickToBottom()
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    errorText.value = err instanceof Error ? err.message : '打开对话失败'
  }
}

/** 把路径记到当前空间下（已存在则不动），并更新当前目录。 */
function directoryTouched(path: string, requested: string): void {
  const id = workspaceId.value
  if (!id) return
  workspace.value = path
  const key = directoryKey(requested)
  spaces.setCurrentDirectory(id, key)
  if (!spaces.directories(id).includes(key)) {
    directories.value = spaces.addDirectory(id, key)
    void spaces.rememberGit(id, [key])
  } else {
    directories.value = spaces.directories(id)
  }
}

/** 进入空间时恢复上次目录；没有目录时回落到默认目录。 */
async function restoreDirectory(): Promise<string> {
  const id = workspaceId.value
  const fallback = directoryKey(defaultWorkspace.value)
  const saved = id ? spaces.currentDirectory(id) : ''
  const target = saved || fallback
  try {
    const path = await window.api!.loop.setWorkspace(target || '')
    if (id) spaces.setCurrentDirectory(id, path)
    return path
  } catch {
    return target
  }
}

/**
 * 空间下的目录：用户登记过的目录 + 默认目录兜底。
 * 空间在上、目录在下，首次进入一个没有目录的空间时至少能看到默认目录。
 */
async function ensureDirectories(): Promise<string[]> {
  const id = workspaceId.value
  if (!id) return []
  const existing = spaces.directories(id)
  if (existing.length) {
    // 单目录时代的旧键在读取时已并入列表，这里写回一次把旧键清掉。
    spaces.setDirectories(id, existing)
    return spaces.directories(id)
  }
  const fallback = directoryKey(defaultWorkspace.value)
  if (!fallback) return []
  spaces.addDirectory(id, fallback)
  spaces.setCurrentDirectory(id, fallback)
  return spaces.directories(id)
}

/** 切换当前目录（不改变空间归属）。 */
async function selectDirectory(path: string): Promise<void> {
  if (!window.api?.loop) {
    errorText.value = '工作目录只能在桌面端切换'
    return
  }
  const generation = bootGeneration
  const id = workspaceId.value
  const key = directoryKey(path)
  try {
    const next = await window.api.loop.setWorkspace(key)
    if (disposed || generation !== bootGeneration) return
    workspace.value = next
    if (id) {
      directories.value = spaces.addDirectory(id, key)
      spaces.setCurrentDirectory(id, key)
    }
    await refreshWorkspaces()
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    errorText.value = err instanceof Error ? err.message : '切换工作目录失败'
  }
}

/** 目录栏点击：切目录并清空当前会话视图。 */
async function onSelectDirectory(path: string): Promise<void> {
  if (sending.value) return
  const before = directoryKey(workspace.value)
  await selectDirectory(path)
  if (directoryKey(workspace.value) === before) return
  startNew()
}

/** 把目录加入当前空间（不切换空间）。 */
async function onAddDirectory(seed = ''): Promise<void> {
  if (!workspaceId.value) return
  if (!window.api?.loop) {
    errorText.value = '工作目录只能在桌面端添加'
    return
  }
  let path = seed.trim()
  if (!path) path = (await window.api.loop.pickDirectory().catch(() => '')).trim()
  if (!path) return
  const isFolder = await window.api.loop.isDirectory(path).catch(() => false)
  if (!isFolder) {
    errorText.value = '只能拖入文件夹'
    return
  }
  directories.value = spaces.addDirectory(workspaceId.value, path)
  // 新加入的目录如果是 Git 仓库，记下远端地址（只存本机）。
  void spaces.rememberGit(workspaceId.value, [path])
  await refreshWorkspaces()
  await selectDirectory(path)
  startNew()
}

/** 从空间移除目录；只是取消登记，不会删除本机文件。 */
async function onDropDirectory(path: string): Promise<void> {
  const id = workspaceId.value
  if (!id) return
  directories.value = spaces.removeDirectory(id, path)
  if (directoryKey(workspace.value) === directoryKey(path)) {
    const next = spaces.currentDirectory(id)
    if (next) await selectDirectory(next)
    startNew()
  }
}

function startNew(): void {
  activeId.value = null
  timeline.value = []
  errorText.value = ''
}

async function editAndSend(messageId: number, text: string): Promise<void> {
  const content = text.trim()
  if (!content || sending.value) return
  if (!activeId.value) {
    errorText.value = '当前没有会话，无法重新发送'
    return
  }
  if (!modelId.value) {
    errorText.value = '先选择一个模型'
    return
  }
  if (!workspace.value) {
    errorText.value = '先选择工作目录'
    return
  }
  errorText.value = ''
  const generation = bootGeneration
  const conversationId = activeId.value
  try {
    const detail = await revertConversation(conversationId, messageId)
    if (disposed || generation !== bootGeneration || activeId.value !== conversationId) return
    timeline.value = messagesToTimeline(detail.messages)
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    errorText.value = err instanceof Error ? err.message : '回退消息失败'
    return
  }
  await send(content)
}

async function removeConversation(id: number): Promise<void> {
  const target = conversations.value.find((item) => item.id === id)
  dialog.warning({
    title: '删除对话',
    content: `「${target?.title || '未命名对话'}」删除后无法恢复，确认删除吗？`,
    positiveText: '删除',
    negativeText: '取消',
    danger: true,
    onPositiveClick: async () => {
      await deleteConversation(id)
      conversations.value = conversations.value.filter((item) => item.id !== id)
      if (activeId.value === id) startNew()
    }
  })
}

/** 打开重命名弹窗。 */
function openRename(id: number): void {
  renameTarget.value = conversations.value.find((item) => item.id === id) || null
  if (!renameTarget.value) return
  renameOpen.value = true
}

/** 保存会话标题。 */
async function onRenameConfirm(title: string): Promise<void> {
  const target = renameTarget.value
  const value = title.trim()
  if (!target || !value || renaming.value) return
  renaming.value = true
  try {
    const saved = await renameConversation(target.id, value)
    target.title = saved?.title || value
    renameOpen.value = false
  } catch (err) {
    message.error(err instanceof Error ? err.message : '重命名失败')
  } finally {
    renaming.value = false
  }
}

/** 重新读取目录列表与自定义名称。 */
async function refreshWorkspaces(): Promise<void> {
  if (!window.api?.loop) return
  const entries = await window.api.loop.listWorkspaceEntries().catch(() => [])
  workspaceNames.value = Object.fromEntries(entries.map((item) => [item.path, item.name]))
}

/** 打开新建目录弹窗；拖入文件夹时直接带上路径。 */
async function openWorkspaceDialog(seed = ''): Promise<void> {
  if (!window.api?.loop) {
    errorText.value = '工作目录只能在桌面端创建'
    return
  }
  const preset = seed.trim()
  if (preset) {
    const isFolder = await window.api.loop.isDirectory(preset).catch(() => false)
    if (!isFolder) {
      errorText.value = '只能拖入文件夹'
      return
    }
  }
  workspaceDialogSeed.value = preset
  workspaceDialogMode.value = 'create'
  workspaceDialogName.value = ''
  workspaceDialogOpen.value = true
}

/** 打开编辑目录弹窗：只改显示名，不动本机目录绑定。 */
function openWorkspaceEdit(path: string): void {
  if (!window.api?.loop) {
    errorText.value = '工作目录只能在桌面端编辑'
    return
  }
  const target = path.trim()
  if (!target) return
  workspaceDialogSeed.value = target
  workspaceDialogMode.value = 'edit'
  workspaceDialogName.value = workspaceNames.value[target] || ''
  workspaceDialogOpen.value = true
}

/** 目录弹窗确认：已登记的目录只刷新名称，新目录再加入空间并切过去。 */
async function onWorkspaceCreated(entry: { path: string }): Promise<void> {
  await refreshWorkspaces()
  const id = workspaceId.value
  if (!id) return
  if (spaces.directories(id).includes(entry.path)) {
    // 编辑已有目录时顺手补一次 Git 地址，之前没探测到也不会被覆盖。
    void spaces.rememberGit(id, [entry.path])
    return
  }
  await onAddDirectory(entry.path)
}

/** 输入框目录菜单：回到默认目录（仍属于当前空间）。 */
async function clearWorkspace(): Promise<void> {
  if (sending.value) return
  await onSelectDirectory(directoryKey(defaultWorkspace.value))
}

/** 输入框目录菜单切换目录；目录始终属于当前空间。 */
async function changeWorkspace(path: string): Promise<void> {
  if (sending.value) return
  await onSelectDirectory(path)
}

async function readChatStream(
  conversationId: number,
  body: Parameters<typeof streamChat>[1]
): Promise<string> {
  let streamError = ''
  const generation = bootGeneration
  const signal = abort?.signal
  if (!signal) throw new Error('发送已中断')
  await streamChat(
    conversationId,
    body,
    (event) => {
      if (disposed || generation !== bootGeneration || signal.aborted) return
      if (event.type === 'error') streamError = event.error || event.text || '模型没有返回内容'
      timeline.value = applyChatEvent(timeline.value, event)
      void stickToBottom()
    },
    signal
  )
  return streamError
}

async function send(text: string): Promise<void> {
  if (sending.value) return
  // 只发送输入框里仍然保留的引用；用户删掉 `path:行号` 后对应代码块不再混进消息。
  const contexts = composerContexts.value.filter((block) => text.includes(contextHeader(block)))
  if (!text && contexts.length === 0) return
  if (!spaceReady.value || !workspaceId.value) {
    errorText.value = '请先在主窗口打开一个工作空间'
    return
  }
  errorText.value = ''
  if (!modelId.value) {
    errorText.value = '先选择一个模型'
    return
  }
  if (!workspace.value) {
    errorText.value = '先选择工作目录'
    return
  }
  // 引用头就地展开成代码块：消息里每条引用只出现一次，不会和草稿里的胶囊重复
  const content = inlineContexts(text, contexts)
  const title = text ? text.slice(0, 24) : `查看 ${contexts[0]?.name || '代码'}`
  const generation = bootGeneration
  const selectedSpace = workspaceId.value
  const controller = new AbortController()
  abort = controller
  sending.value = true
  composerContexts.value = []
  timeline.value.push({ kind: 'user', id: nextId('user'), text: content })
  await stickToBottom()
  try {
    if (disposed || generation !== bootGeneration || controller.signal.aborted) return
    if (!activeId.value) {
      const created = await createConversation({
        modelId: modelId.value,
        clientId: session.clientId,
        title,
        workspace: workspace.value,
        workspaceId: selectedSpace
      })
      if (disposed || generation !== bootGeneration || controller.signal.aborted) return
      conversations.value = [created, ...conversations.value]
      activeId.value = created.id
    }
    const streamError = await readChatStream(activeId.value, {
      content,
      agentId: agentId.value,
      clientId: session.clientId
    })
    if (disposed || generation !== bootGeneration) return
    const detail = await getConversation(activeId.value)
    if (disposed || generation !== bootGeneration) return
    timeline.value = messagesToTimeline(detail.messages)
    if (streamError) errorText.value = streamError
    const current = conversations.value.find((item) => item.id === activeId.value)
    if (current && detail.title) current.title = detail.title
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    if (err instanceof DOMException && err.name === 'AbortError') {
      timeline.value.push({ kind: 'note', id: nextId('stop'), text: '已停止', tone: 'info' })
    } else {
      errorText.value = err instanceof Error ? err.message : '发送失败'
    }
  } finally {
    if (abort === controller) {
      sending.value = false
      abort = null
    }
    await stickToBottom()
  }
}

function stop(): void {
  abort?.abort()
}

async function resumeWithAnswer(payload: QuestionAnswerPayload): Promise<void> {
  if (!modelId.value) throw new Error('先选择一个模型')
  if (!activeId.value) throw new Error('当前没有会话，无法提交')
  const generation = bootGeneration
  const conversationId = activeId.value
  const controller = new AbortController()
  sending.value = true
  abort = controller
  try {
    const streamError = await readChatStream(conversationId, {
      agentId: agentId.value,
      clientId: session.clientId,
      toolResults: [
        {
          toolCallId: payload.toolCallId,
          name: 'AskQuestion',
          result: JSON.stringify({ answers: payload.answers })
        }
      ]
    })
    if (disposed || generation !== bootGeneration) return
    if (streamError) errorText.value = streamError
    const detail = await getConversation(conversationId)
    if (disposed || generation !== bootGeneration) return
    timeline.value = messagesToTimeline(detail.messages)
    const answered = timeline.value.find(
      (item): item is Extract<TimelineItem, { kind: 'tool' }> =>
        item.kind === 'tool' && item.id === payload.toolCallId
    )
    if (answered?.question?.status === 'pending') {
      answered.question.error = '答案没有写入这一轮'
      return
    }
    const current = conversations.value.find((item) => item.id === activeId.value)
    if (current && detail.title) current.title = detail.title
  } finally {
    if (abort === controller) {
      sending.value = false
      abort = null
    }
    if (!disposed && generation === bootGeneration) await stickToBottom()
  }
}

async function onAnswerQuestion(payload: QuestionAnswerPayload): Promise<void> {
  const block = timeline.value.find(
    (item): item is Extract<TimelineItem, { kind: 'tool' }> =>
      item.kind === 'tool' && item.id === payload.toolCallId
  )
  if (!block?.question || block.question.status !== 'pending') return
  if (!activeId.value) {
    block.question.error = '当前没有会话，无法提交'
    return
  }
  if (!payload.questionId) {
    block.question.error = '缺少提问编号'
    return
  }
  const conversationId = activeId.value
  const generation = bootGeneration
  block.question.status = 'submitting'
  block.question.error = ''
  try {
    if (sending.value) {
      await answerQuestion(conversationId, payload.questionId, payload.answers)
    } else {
      await resumeWithAnswer(payload)
    }
    if (disposed || generation !== bootGeneration) return
    const current = timeline.value.find(
      (item): item is Extract<TimelineItem, { kind: 'tool' }> =>
        item.kind === 'tool' && item.id === payload.toolCallId
    )
    if (current?.question?.status === 'submitting') {
      current.question.status = 'done'
      current.question.error = ''
    }
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    const current = timeline.value.find(
      (item): item is Extract<TimelineItem, { kind: 'tool' }> =>
        item.kind === 'tool' && item.id === payload.toolCallId
    )
    if (current?.question && current.question.status === 'submitting') {
      current.question.status = 'pending'
      current.question.error = err instanceof Error ? err.message : '提交失败'
    }
  }
}

async function stickToBottom(): Promise<void> {
  await nextTick()
  const pane = scroller.value
  if (pane) pane.scrollTop = pane.scrollHeight
}

function numberOrNull(value: string | null): number | null {
  if (!value) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}
</script>

<template>
  <div class="flex h-full min-h-0 text-[var(--ec-fg)]">
    <WorkspaceNav v-if="isChat" active="chat" />
    <DirectorySidebar
      v-if="isChat"
      :conversations="spaceConversations"
      :directories="directories"
      :workspace="workspace"
      :default-workspace="defaultWorkspace"
      :workspace-names="workspaceNames"
      @select="onSelectDirectory"
      @edit="openWorkspaceEdit"
      @add-directory="openWorkspaceDialog()"
      @add-folder="openWorkspaceDialog"
      @drop-directory="onDropDirectory"
    />
    <section class="ec-stage flex min-w-0 flex-1 flex-col">
      <header
        class="window-drag flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[var(--ec-border)] px-5"
      >
        <p class="min-w-0 truncate text-sm text-[var(--ec-fg)]">
          {{ conversations.find((item) => item.id === activeId)?.title || '新对话' }}
        </p>
        <div class="flex shrink-0 items-center gap-1">
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            title="代码编辑器（当前目录）"
            :disabled="!workspace"
            @click="onQuickAction('editor')"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M8 6l-6 6 6 6M16 6l6 6-6 6" />
            </svg>
          </button>
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            title="Git 源代码管理（当前目录）"
            :disabled="!workspace"
            @click="onQuickAction('git')"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <circle cx="6" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="9" r="3" />
              <path d="M6 9v6M18 12a6 6 0 0 1-6 6H9" />
            </svg>
          </button>
          <button
            ref="todoAnchor"
            type="button"
            class="relative flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            title="待办"
            @click="openTodoOverlay()"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <rect x="4" y="4" width="16" height="16" rx="3" />
              <path d="M8.5 12.5l2.5 2.5 4.5-5" />
            </svg>
            <span
              v-if="todoBadge"
              class="absolute -right-0.5 -top-0.5 min-w-[15px] rounded-full bg-[var(--ec-danger)] px-1 py-[1px] text-center text-[10px] font-semibold leading-none text-white"
              :title="`${todoPendingCount} 条待办未完成`"
            >
              {{ todoBadge }}
            </span>
          </button>
          <button
            type="button"
            class="relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors"
            :class="
              terminalOpen
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_16%,transparent)] text-[var(--ec-accent)]'
                : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]'
            "
            title="终端（当前目录）"
            aria-label="打开终端"
            :aria-expanded="terminalOpen"
            @click="terminalOpen = !terminalOpen"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M7 9l3 3-3 3M13 15h4" />
            </svg>
            <span
              v-if="terminalBadge"
              class="absolute -right-0.5 -top-0.5 min-w-[15px] rounded-full bg-[var(--ec-accent)] px-1 py-[1px] text-center text-[10px] font-semibold leading-none text-white"
              :title="`当前目录还有 ${terminalBadge} 个终端在后台`"
            >
              {{ terminalBadge }}
            </span>
          </button>
        </div>
      </header>
      <!-- 终端弹窗：锚在待办图标底边，向右工具条左侧展开 -->
      <TerminalPopover
        v-model:show="terminalOpen"
        :anchor="todoAnchor"
        :cwd="workspace"
        :dir-label="devDirLabel"
        :open-session-id="terminalOpenSessionId"
      />
      <p
        v-if="errorText"
        class="border-b border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-5 py-2 text-sm text-[var(--ec-danger)]"
      >
        {{ errorText }}
      </p>
      <div ref="scroller" class="min-h-0 flex-1 overflow-auto">
        <ChatTimeline
          :items="timeline"
          :sending="sending"
          :skill-names="agentSkills.map((skill) => skill.name)"
          @answer="onAnswerQuestion"
          @edit-send="editAndSend"
          @open-ref="openEditorAt"
        />
      </div>
      <ChatComposer
        ref="composerRef"
        v-model:agent-id="agentId"
        v-model:model-id="modelId"
        :agents="agents"
        :agent-locked="activeId !== null || sending"
        :models="models"
        :sending="sending"
        :skills="agentSkills"
        :seed="composerSeed"
        :seed-key="composerSeedKey"
        :workspace="workspace"
        :directories="directories"
        :recent-workspaces="recentWorkspaces"
        :default-workspace="defaultWorkspace"
        :workspace-names="workspaceNames"
        @send="send"
        @stop="stop"
        @open-ref="openEditorAt"
        @quick-action="onQuickAction"
        @refresh-skills="onRefreshSkills"
        @change-workspace="changeWorkspace"
        @clear-workspace="clearWorkspace"
        @create-workspace="openWorkspaceDialog()"
      />
    </section>
    <ConversationSidebar
      v-if="isChat"
      :conversations="currentConversations"
      :active-id="activeId"
      :socket-status="socketStatus"
      :workspace="workspace"
      :default-workspace="defaultWorkspace"
      :workspace-id="workspaceId"
      @select="selectConversation"
      @create="createConversationFromNav(workspace)"
      @rename="openRename"
      @remove="removeConversation"
    />
    <WorkspaceDialog
      v-model:show="workspaceDialogOpen"
      :initial-path="workspaceDialogSeed"
      :initial-name="workspaceDialogName"
      :mode="workspaceDialogMode"
      :default-workspace="defaultWorkspace"
      @created="onWorkspaceCreated"
    />
    <RenameDialog
      v-model:show="renameOpen"
      :value="renameTarget?.title || ''"
      :saving="renaming"
      @confirm="onRenameConfirm"
    />
    <DevOverlay
      ref="devOverlayRef"
      v-model:show="devOverlayShow"
      :dir="workspace"
      :dir-label="devDirLabel"
      @add-context="onDevAddContext"
      @fill-chat="onTodoFill"
    />
  </div>
</template>
