<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import CheckSquareIcon from '@/components/icons/CheckSquareIcon.vue'
import CodeIcon from '@/components/icons/CodeIcon.vue'
import GitBranchIcon from '@/components/icons/GitBranchIcon.vue'
import TerminalPromptIcon from '@/components/icons/TerminalPromptIcon.vue'
import HistoryIcon from '@/components/icons/HistoryIcon.vue'
import XIcon from '@/components/icons/XIcon.vue'
import { useRoute, useRouter } from 'vue-router'
import { listModels, listServerAgents, type AgentItem, type ModelItem } from '@/api/catalog'
import { answerQuestion } from '@/api/chat'
import type { SkillOption } from './skillSlash'
import {
  createConversation,
  deleteConversation,
  getConversation,
  renameConversation,
  revertConversation,
  listConversations,
  type Conversation
} from '@/api/conversations'
import { retainClientSocket } from '@/lib/clientSocket'
import type { ChatAttachmentInput } from '@/api/chat'

import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useChatRunStore } from '@/stores/chatRunStore'
import { routeWorkspaceId } from '@/api/workspaces'
import { useDialog, useMessage } from '@/components/ui/feedback'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { SelectOption } from '@/components/ui/types'
import WorkspaceDialog from '@/components/WorkspaceDialog.vue'
import WorkspaceEditorDialog from '@/components/WorkspaceEditorDialog.vue'
import type { Workspace } from '@/api/workspaces'
import { finishScheduledRun, takePendingRun } from '@/views/schedules/runner'
import { submitChatErrorFeedback } from '@/api/feedback'
import { messagesToTimeline } from './applyEvent'
import ChatComposer from './components/ChatComposer.vue'
import RunErrorBanner from './components/RunErrorBanner.vue'
import ChatTimeline from './components/ChatTimeline.vue'
import ConversationPopover from './components/ConversationPopover.vue'
import DirectorySidebar from './components/DirectorySidebar.vue'
import WorkspaceNav from '@/components/WorkspaceNav.vue'
import RenameDialog from './components/RenameDialog.vue'
import DevOverlay from '@/components/devedit/DevOverlay.vue'
import TerminalPopover from '@/components/terminal/TerminalPopover.vue'
import { useTodoStore } from '@/stores/todoStore'
import { useProcessManagerStore } from '@/stores/processManagerStore'
import { useTerminalStore } from '@/stores/terminalStore'
import { useRunStore } from '@/stores/runStore'
import { setPendingTodoOpen, startTodoReminder, takePendingTodoOpen } from '@/lib/todoReminder'
import { takePendingTerminalOpen, type TerminalOpenIntent } from '@/lib/pendingTerminal'
import { fileService } from '@/lib/fileService'
import type { TodoRef } from '@shared/todo'
import { folderLabel } from '@/lib/workspaceLabel'
import { contextHeader, inlineContexts, mergeContextBlocks } from '@shared/editorSearch'
import type { EditorContextBlock, EditorLineRef } from '@shared/editor'
import type { QuestionAnswerPayload, TimelineItem } from './types'

const session = useSessionStore()
const spaces = useWorkspaceStore()
const dialog = useDialog()
const message = useMessage()
const route = useRoute()
const router = useRouter()
const agents = ref<AgentItem[]>([])
/** 智能体列表加载态：加载中显示「加载智能体…」，失败给重试，别让下拉永远灰着。 */
const agentsLoading = ref(false)
const agentsError = ref('')
const models = ref<ModelItem[]>([])
/** 当前智能体绑定的技能，供输入框「/」选择。 */
const agentSkills = ref<SkillOption[]>([])
const skillsCache = new Map<number, SkillOption[]>()
const conversations = ref<Conversation[]>([])
const activeId = ref<number | null>(null)
/**
 * 当前会话使用的智能体（本机包 id）。为空时按默认口径取偏好或第一个可用包：
 * 新会话不再继承上一个会话的选择，避免所有会话共用一个值。
 */
const agentId = ref('')

/** 会话 → 智能体标识。服务端会话不保存智能体，这里按会话分别记住，切换时不串台。 */
const CONVERSATION_AGENT_KEY = 'everycode.conversationAgentId'

/** 按账号与接口地址隔离：不同服务端/账号的会话 id 会重复，不能共用一份映射。 */
function conversationAgentStorageKey(): string {
  return `${CONVERSATION_AGENT_KEY}:${session.apiBase}:${session.clientId}`
}

function readConversationAgentIds(): Record<string, string> {
  try {
    const raw = localStorage.getItem(conversationAgentStorageKey())
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) out[key] = value.trim()
    }
    return out
  } catch {
    return {}
  }
}

const conversationAgentIds = ref<Record<string, string>>(readConversationAgentIds())

/** 记下某个会话选用的智能体；空值表示回到默认口径（用户偏好或第一个本机包）。 */
function rememberConversationAgent(id: number | null, value: string): void {
  if (!id) return
  const key = String(id)
  const next = { ...conversationAgentIds.value }
  if (value.trim()) next[key] = value.trim()
  else delete next[key]
  conversationAgentIds.value = next
  localStorage.setItem(conversationAgentStorageKey(), JSON.stringify(next))
}

/**
 * 会话主动选用的智能体：本会话记录过、且仍在服务端列表里才用；
 * 没记录或已失效时留空，表示跟随服务端配置的默认智能体。
 */
function agentForConversation(id: number | null): string {
  const stored = id ? conversationAgentIds.value[String(id)] || '' : ''
  return stored && agents.value.some((agent) => agent.agentId === stored) ? stored : ''
}

/** 真正要发给服务端的智能体：用户选过且仍可用才带，否则留空交给服务端默认。 */
function effectiveAgentId(): string {
  const current = agentId.value.trim()
  return current && agents.value.some((agent) => agent.agentId === current) ? current : ''
}

/** 服务端标记的默认智能体：只用于在界面上展示其技能，不参与请求。 */
function serverDefaultAgentId(): string {
  return agents.value.find((agent) => agent.agentId && agent.isDefault)?.agentId || ''
}

/** 智能体列表失败后的重试：不动其它区域，只重拉列表。 */
async function reloadAgents(): Promise<void> {
  agentsLoading.value = true
  agentsError.value = ''
  try {
    agents.value = await listServerAgents()
    // 选中的智能体可能已不可见：清掉选择，回到跟随服务端默认。
    if (!effectiveAgentId()) agentId.value = ''
    loadAgentSkills(currentAgentDbId.value, true)
  } catch (err) {
    agentsError.value = err instanceof Error ? err.message : '智能体列表加载失败'
  } finally {
    agentsLoading.value = false
  }
}

/** 输入框里选了智能体：记住到当前会话（新会话等落库后在发送时再记）。 */
function onAgentSelect(value: string): void {
  agentId.value = value
  rememberConversationAgent(activeId.value, value)
}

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
/** 分组编辑器（新建/编辑分组）：分组只是目录容器。 */
const groupDialogOpen = ref(false)
const editingGroup = ref<Workspace | null>(null)
const renameTarget = ref<Conversation | null>(null)
const renameOpen = ref(false)
const renaming = ref(false)
const chatRuns = useChatRunStore()
const runStore = useRunStore()
/**
 * 只在「正在建会话、还没有会话 id」这一小段锁住输入框。
 * 不能拿它覆盖整轮运行：send() 要等运行结束才返回，那样同一目录里第一个会话
 * 还在跑时，新建的会话会被误判成「排队中」，消息直接塞回输入框发不出去。
 */
const creating = ref(false)
/** 时间轴由运行中心持有：切走会话、切走项目都不会把流打断 */
const timeline = computed(() => (activeId.value ? chatRuns.itemsOf(activeId.value) : []))
/**
 * 只有「当前这个会话正在跑」才置灰输入框。
 * 别的会话在跑不影响这里：运行状态一律按 activeId 查 runStore，
 * 新建会话期间再由 creating 兜住（这时还没有 id 可查）。
 */
const sending = computed(() => creating.value || runStore.statusOf(activeId.value) === 'running')
/**
 * 点了停止、但服务端还没回 idle 的这一小段由运行中心记着：
 * 本机 abort 会让 sending 当场变 false，可服务端还要一会儿才真正停下。
 */
const stopping = computed(() => (activeId.value ? chatRuns.isStopping(activeId.value) : false))
/** 当前会话最近一次运行的失败提示，点掉侧栏提示后一起消失 */
const runError = computed(() => {
  const record = runStore.recordOf(activeId.value)
  // 用户自己点停止不算失败，别弹红条。
  if (!record || record.status !== 'failed' || record.error === '已停止') return ''
  return record.error
})
const errorText = ref('')

// 错误统一走轻提示，不在页面顶部压一条红条：设置 errorText 的地方不用改，
// 这里收到值就弹一次 message 并清空，避免重复提示。
watch(errorText, (value) => {
  if (!value) return
  message.error(value)
  errorText.value = ''
})

/** 发送失败浮窗：错误原文 + 触发它的用户原文 + 反馈状态。 */
interface SendErrorState {
  text: string
  prompt: string
  conversationId: number | null
  agentId: string
  modelName: string
  workspace: string
  runId: string
}
const sendError = ref<SendErrorState | null>(null)
const sendErrorFeedback = ref<'idle' | 'sending' | 'sent' | 'failed'>('idle')
const sendErrorFeedbackText = ref('')
/** 每个会话最近一次发出的原文：运行在后台失败时也要能把原文回填。 */
const lastSendText = ref<Record<number, string>>({})
/** 输入框当前内容：回填前判断用户是不是已经在改别的消息。 */
const composerDraft = ref('')

function modelLabel(id: number | null): string {
  const item = models.value.find((model) => model.id === id)
  if (!item) return ''
  return item.providerName ? `${item.providerName} / ${item.name}` : item.name
}

/**
 * 服务端报错走浮窗，而不是 3 秒就消失的轻提示：
 * 用户要能看清、能复制、能一键反馈；同时把发送前的原文放回输入框。
 */
function reportSendError(
  text: string,
  prompt: string,
  conversationId: number | null = activeId.value,
  runId = ''
): void {
  const cleaned = (text || '').trim()
  if (!cleaned || cleaned === '已停止') return
  const previous = sendError.value
  if (previous && previous.text === cleaned && previous.prompt === prompt) {
    if (runId) previous.runId = runId
    return
  }
  sendError.value = {
    text: cleaned,
    prompt,
    conversationId,
    agentId: agentId.value,
    modelName: modelLabel(modelId.value),
    workspace: workspace.value,
    runId
  }
  sendErrorFeedback.value = 'idle'
  sendErrorFeedbackText.value = ''
  // 输入框为空才回填：用户已经在写别的消息时不要抢走他的字。
  if (prompt && !composerDraft.value.trim()) restoreComposer(prompt)
}

function closeSendError(): void {
  sendError.value = null
  sendErrorFeedback.value = 'idle'
  sendErrorFeedbackText.value = ''
}

async function feedbackSendError(): Promise<void> {
  const current = sendError.value
  if (!current || sendErrorFeedback.value === 'sending' || sendErrorFeedback.value === 'sent')
    return
  sendErrorFeedback.value = 'sending'
  sendErrorFeedbackText.value = ''
  try {
    await submitChatErrorFeedback({
      content: current.text,
      prompt: current.prompt,
      conversationId: current.conversationId ?? undefined,
      runId: current.runId,
      agentId: current.agentId,
      modelName: current.modelName,
      workspace: current.workspace,
      page: 'chat'
    })
    sendErrorFeedback.value = 'sent'
    message.success('反馈已提交，谢谢')
  } catch (err) {
    sendErrorFeedback.value = 'failed'
    sendErrorFeedbackText.value = err instanceof Error ? err.message : '提交失败'
  }
}

// 切到别的会话时，旧会话的浮窗不该跟过来；切回来的失败记录由下面的 watcher 重新补齐。
watch(activeId, (id) => {
  if (sendError.value && sendError.value.conversationId !== id) closeSendError()
})

let lastRunError = ''
watch(runError, (value) => {
  // 本轮恢复正常后清掉去重标记：同一句错误再次出现时还能弹浮窗。
  if (!value) {
    lastRunError = ''
    return
  }
  if (value === lastRunError) return
  lastRunError = value
  const id = activeId.value
  reportSendError(value, id ? lastSendText.value[id] || '' : '', id)
})
const scroller = ref<HTMLElement | null>(null)
const composerSeed = ref('')
const composerSeedKey = ref(0)
/** 每个目录的输入草稿：切页面、切会话、切目录回来都能接着写。 */
const DRAFT_KEY = 'everycode.chatDraft'

function draftStorageKey(dir: string): string {
  return `${DRAFT_KEY}:${session.apiBase}:${session.clientId}:${dir}`
}

function readDraft(dir: string): string {
  if (!dir) return ''
  try {
    return localStorage.getItem(draftStorageKey(dir)) || ''
  } catch {
    return ''
  }
}

function writeDraft(dir: string, text: string): void {
  if (!dir) return
  try {
    const key = draftStorageKey(dir)
    if (text.trim()) localStorage.setItem(key, text)
    else localStorage.removeItem(key)
  } catch {
    /* 本地存储不可用时只影响草稿记忆，不影响对话 */
  }
}

/** 把目录的草稿填回输入框；空草稿也填，免得把上一个目录的内容带过来。 */
function restoreDraft(dir: string): void {
  if (!dir) return
  composerSeed.value = readDraft(dir)
  composerSeedKey.value += 1
}

function onDraftChange(text: string): void {
  composerDraft.value = text
  writeDraft(workspace.value, text)
}

/** 前置条件不满足时把内容放回输入框，别把用户刚打的字吞掉。 */
function restoreComposer(text: string): void {
  composerSeed.value = text
  composerSeedKey.value += 1
}

/** 当前会话的待发送队列。 */
const queuedMessages = computed(() => chatRuns.queueOf(activeId.value))

function removeQueued(itemId: number): void {
  if (activeId.value) chatRuns.dropQueued(activeId.value, itemId)
}

/** 点排队消息：撤出队列，收回输入框继续编辑。 */
function pullQueued(item: { id: number; content: string }): void {
  composerSeed.value = item.content
  composerSeedKey.value += 1
  removeQueued(item.id)
}

// 切换目录（或重新进页面）时把该目录的草稿填回去；同目录里切会话不动，草稿本来还在。
watch(workspace, (next, prev) => {
  if (next !== prev) restoreDraft(next)
})
/** 编辑器选中区域带过来的代码片段，发送时按输入框里的引用筛选后编译。 */
const composerContexts = ref<EditorContextBlock[]>([])
const composerRef = ref<InstanceType<typeof ChatComposer> | null>(null)

/** 开发浮窗：会话顶部「代码编辑器」入口，全屏浮层。 */
const processManagerStore = useProcessManagerStore()
const devOverlayShow = ref(false)
const devOverlayRef = ref<InstanceType<typeof DevOverlay> | null>(null)
/** 待办图标在工具条上，也是终端弹窗的锚点：弹窗从它底边往下展开。 */
const rootRef = ref<HTMLElement | null>(null)
/** 待办按钮的锚点：不用模板 ref，避免 ref 赋值反过来触发自身渲染。 */
const todoAnchor = ref<HTMLElement | null>(null)
/** 终端弹窗开关，与待办共用同一个锚点，避免两套定位逻辑。 */
const terminalOpen = ref(false)
/** 会话浮层开关，锚点是工具条上的历史图标按钮。 */
const conversationOpen = ref(false)
/** 历史图标按钮的锚点：模板 ref 直接拿到元素，浮层按它的矩形定位。 */
const conversationAnchor = ref<HTMLElement | null>(null)
/** 从后台小坞点进来的会话：弹窗展开后要直接切到这一页签 */
const terminalOpenSessionId = ref('')
const todoStore = useTodoStore()
const terminalStore = useTerminalStore()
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

/**
 * 头部快捷入口与输入框 /git、/edit、/ps 共用。
 * 进程管理器是全局浮窗（不绑目录、不寄生在开发浮窗里），其余仍走开发浮窗。
 */
function onQuickAction(page: 'git' | 'editor' | 'processes'): void {
  if (page === 'processes') {
    processManagerStore.openPanel()
    return
  }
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
const isChat = computed(() => route.name === 'chat')
const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))
/** 当前分组作用域 id；null 表示未分组（无 workspaceId）。 */
const activeGroupId = computed<number | null>(() => workspaceId.value ?? null)
const spaceReady = ref(false)
let disposed = false
let bootGeneration = 0

/** 当前作用域 id：分组用其 id，未分组按服务端约定用 0。 */
const scopeId = computed(() => workspaceId.value ?? 0)

/** 当前作用域下的全部会话（归属以服务端 workspaceId 为准，未分组=0）。 */
const spaceConversations = computed(() =>
  conversations.value.filter((item) => (item.workspaceId ?? 0) === scopeId.value)
)

/** 归一目录键：空路径按空串处理（不再兜底到系统默认目录）。 */
function directoryKey(path: string | undefined): string {
  return (path || '').trim()
}

/** 当前目录下的会话；目录只是分组内的会话归属。 */
const currentConversations = computed(() => {
  const target = directoryKey(workspace.value)
  return spaceConversations.value.filter((item) => directoryKey(item.workspace) === target)
})

/** 侧栏用的分组列表 + 未分组目录（分组只是目录容器，侧栏跨分组展示）。 */
const sidebarGroups = computed(() =>
  spaces.items.map((item) => ({
    id: item.id,
    name: item.name,
    directories: spaces.directories(item.id)
  }))
)
const ungroupedDirs = computed(() => spaces.ungroupedDirectories())
/** 目录 → 所属分组 id（未分组为 null）。 */
function groupIdOfDirectory(path: string): number | null {
  const target = path.trim()
  if (!target) return null
  const hit = spaces.items.find((item) => spaces.directories(item.id).includes(target))
  return hit ? hit.id : null
}

/**
 * 会话 → 模型 ID。服务端不保存「会话用了哪个模型」，选择只记在本机磁盘上；
 * 发消息时随请求带上去，切会话按各自的记录恢复，A 会话换模型不会改到 B。
 */
const CONVERSATION_MODEL_KEY = 'everycode.conversationModelId'

/** 与智能体一样按账号与接口地址隔离：不同服务端的会话 id 会重复。 */
function conversationModelStorageKey(): string {
  return `${CONVERSATION_MODEL_KEY}:${session.apiBase}:${session.clientId}`
}

function readConversationModelIds(): Record<string, number> {
  try {
    const raw = localStorage.getItem(conversationModelStorageKey())
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const id = Number(value)
      if (Number.isFinite(id) && id > 0) out[key] = id
    }
    return out
  } catch {
    return {}
  }
}

const conversationModelIds = ref<Record<string, number>>(readConversationModelIds())

/** 记下某个会话选用的模型；只写本机，不碰服务端。 */
function rememberConversationModel(id: number | null, value: number): void {
  if (!id || !value) return
  const key = String(id)
  if (conversationModelIds.value[key] === value) return
  const next = { ...conversationModelIds.value, [key]: value }
  conversationModelIds.value = next
  localStorage.setItem(conversationModelStorageKey(), JSON.stringify(next))
}

/**
 * 会话该用的模型：本机记过就用本机的，没记过用建会话时服务端存下的模型；
 * 两者都已失效（模型被删/无权限）时回落到第一个可用模型。
 */
function modelForConversation(id: number | null, fallback: number): number | null {
  const stored = id ? conversationModelIds.value[String(id)] || 0 : 0
  const wanted = stored || fallback
  if (models.value.some((item) => item.id === wanted)) return wanted
  return models.value[0]?.id ?? null
}

/** 换了模型：全局键只记「最近一次选择」给新会话当默认值，同时记到当前会话名下。 */
watch(modelId, (value) => {
  if (!value) return
  localStorage.setItem('everycode.modelId', String(value))
  rememberConversationModel(activeId.value, value)
})

/**
 * 「/」技能挂在哪个智能体上：用户选过就用他的选择，
 * 没选时用服务端标记的默认智能体（只为展示技能，不改请求里的 agentId）。
 */
const currentAgentDbId = computed(() => {
  const wanted = effectiveAgentId() || serverDefaultAgentId()
  return agents.value.find((item) => item.agentId === wanted)?.id ?? null
})

watch(
  currentAgentDbId,
  (id) => {
    void loadAgentSkills(id)
  },
  { immediate: true }
)

/**
 * 「/」里可选的技能 = 服务端智能体定义里的 skills（folder 是本机绝对路径）。
 * 只读内存里的列表，按智能体主键缓存，force 时重算。
 */
function loadAgentSkills(id: number | null, force = false): void {
  if (!id) {
    agentSkills.value = []
    return
  }
  const cached = force ? undefined : skillsCache.get(id)
  if (cached) {
    agentSkills.value = cached
    return
  }
  const agent = agents.value.find((item) => item.id === id)
  const seen = new Set<string>()
  const list = (agent?.skills || []).flatMap((skill) => {
    const name = (skill.name ?? '').trim()
    if (!name || seen.has(name)) return []
    seen.add(name)
    return [{ name, description: (skill.description ?? '').trim() }]
  })
  skillsCache.set(id, list)
  if (currentAgentDbId.value === id) agentSkills.value = list
}

/** 菜单打开时静默刷新一次：改了绑定、更新了包之后缓存会滞后。 */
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
  todoAnchor.value = rootRef.value?.querySelector<HTMLElement>('[data-todo-anchor]') ?? null
})

watch(
  () => [session.apiBase, session.apiKey],
  () => {
    bootGeneration += 1
    // 换账号：所有运行都属于旧身份，直接清掉，别让旧流回写到新会话。
    chatRuns.reset()
    creating.value = false
    releaseSocket?.()
    releaseSocket = null
    spaceReady.value = false
    agents.value = []
    models.value = []
    conversations.value = []
    // 换账号/换服务端：会话 id 会重复，记忆换一份。
    conversationAgentIds.value = readConversationAgentIds()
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
    await spaces.load()
    if (!current()) return
    // 旧会话深链接先解析服务端归属：属于某个分组就带 workspaceId 跳过去。
    if (!workspaceId.value) {
      const id = Number(route.query.conversation)
      if (Number.isSafeInteger(id) && id > 0) {
        const detail = await getConversation(id)
        if (!current()) return
        if (detail.workspaceId) {
          await router.replace({
            name: 'chat',
            query: { ...route.query, workspaceId: String(detail.workspaceId) }
          })
          return
        }
      }
      // 解析不到分组：按「未分组」作用域继续，不再强制回主窗口。
    } else if (!spaces.items.some((item) => item.id === workspaceId.value)) {
      errorText.value = '分组不存在或没有访问权限，请返回主窗口重试'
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
    if (current()) errorText.value = err instanceof Error ? err.message : '打开分组失败'
  }
}

onUnmounted(() => {
  disposed = true
  bootGeneration += 1
  if (stickFrame) {
    cancelAnimationFrame(stickFrame)
    stickFrame = 0
  }
  if (scrollFrame) {
    cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
  }
  releaseSocket?.()
  releaseSocket = null
  window.removeEventListener('everycode:open-todo', onExternalTodoOpen)
  window.removeEventListener('everycode:open-terminal', onExternalTerminalOpen)
  releaseTodoReminder?.()
  releaseTodoReminder = null
  // 运行不跟着页面走：切空间/切页签时流继续跑，回来还能接上。
})

watch(
  () => [route.query.draft, route.query.conversation, route.query.run],
  () => {
    void applyIntent()
  }
)

function bindSocket(): void {
  releaseSocket?.()
  releaseSocket = retainClientSocket(session.clientId, () => {
    // 连接状态不再在界面上展示（会话侧栏撤掉了），仍保留订阅以维持长连接。
  })
}

async function boot(generation: number): Promise<void> {
  bindSocket()
  errorText.value = ''
  // 安装、更新、改绑定都会改动技能，缓存整体作废。
  skillsCache.clear()
  agentsLoading.value = true
  agentsError.value = ''
  const [agentList, modelList, conversationList] = await Promise.all([
    listServerAgents().catch((err: Error) => {
      agentsError.value = err.message || '智能体列表加载失败'
      return [] as AgentItem[]
    }),
    listModels().catch(() => []),
    listConversations(session.clientId, scopeId.value).catch((err: Error) => {
      errorText.value = err.message
      return [] as Conversation[]
    })
  ])
  agentsLoading.value = false
  if (disposed || generation !== bootGeneration) return
  agents.value = agentList
  loadAgentSkills(currentAgentDbId.value, true)
  models.value = modelList
  conversations.value = conversationList.filter((item) => (item.workspaceId ?? 0) === scopeId.value)
  if (disposed || generation !== bootGeneration) return
  // 进页面时按当前会话恢复；没记录过就留空，交给服务端默认智能体。
  agentId.value = agentForConversation(activeId.value)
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

/** 接手定时任务的手动运行：流交给运行中心，页面切走也不会中断结算。 */
async function resumeScheduledRun(runId: string): Promise<void> {
  const manual = takePendingRun(runId)
  if (!manual) return
  const task = manual.task
  if (task.workspaceId !== workspaceId.value) {
    await finishScheduledRun(manual, { status: 'failed', error: '任务与当前分组不匹配' })
    errorText.value = '任务与当前分组不匹配'
    return
  }
  activeId.value = manual.conversationId
  agentId.value = task.agentId
  rememberConversationAgent(manual.conversationId, task.agentId)
  if (task.modelId) modelId.value = task.modelId
  errorText.value = ''
  let asked = false
  const outcome = await chatRuns.start({
    conversationId: manual.conversationId,
    workspace: workspace.value,
    prompt: task.prompt,
    content: task.prompt,
    agentId: task.agentId,
    modelId: modelId.value ?? undefined,
    controller: manual.controller,
    onEvent: (event) => {
      if (event.type === 'ask_question') asked = true
    }
  })
  if (asked) {
    await finishScheduledRun(manual, {
      status: 'waiting',
      summary: outcome.summary || '任务里有需要确认的问题'
    })
    return
  }
  if (outcome.ok) {
    await finishScheduledRun(manual, {
      status: 'success',
      summary: outcome.summary || '任务已完成'
    })
    return
  }
  await finishScheduledRun(manual, { status: 'failed', error: outcome.error || '执行失败' })
}

/** 切会话不再被「正在跑」挡住：运行在 store 里，切走只是换个视图。 */
async function selectConversation(id: number): Promise<void> {
  await openConversation(id)
}

async function createConversationFromNav(workspacePath = ''): Promise<void> {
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
  // 上一个会话的发送失败提示不要跟着带过来，切会话重新开始。
  errorText.value = ''
  try {
    const detail = await getConversation(id)
    if (disposed || generation !== bootGeneration) return
    if ((detail.workspaceId ?? 0) !== scopeId.value) {
      throw new Error('此对话不属于当前分组，请从对应分组打开')
    }
    activeId.value = id
    // 恢复这条会话自己选过的智能体；没记录过就留空，交给服务端默认。
    agentId.value = agentForConversation(id)
    // 恢复这条会话自己的模型：选择记在本机，不同会话互不影响。
    // 本机没记过就用建会话时的模型；都已失效时回落到可用模型。
    const restoredModel = modelForConversation(id, detail.modelId)
    if (restoredModel && restoredModel !== modelId.value) modelId.value = restoredModel
    // 主动打开这条会话就算看过提示了：绿点/红点顺手清掉（正在跑的还留着 loading）。
    if (runStore.statusOf(id) !== 'running') runStore.acknowledge(id)
    // 保证这条会话在常驻订阅里：其他终端发起的运行也能实时推过来。
    chatRuns.watch(id)
    // 这个会话正在后台跑：保留实时时间轴，别用服务端快照把它盖回去。
    chatRuns.hydrate(id, messagesToTimeline(detail.messages))
    if (detail.workspace && window.api?.loop) {
      // 打开会话时切到它所在的目录；目录始终属于当前空间。
      const path = await window.api.loop.setWorkspace(detail.workspace)
      if (disposed || generation !== bootGeneration) return
      directoryTouched(path, detail.workspace)
    }
    // 打开会话必须回到底部：这里不受「用户是否在翻历史」的限制。
    stickToBottom(true)
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    errorText.value = err instanceof Error ? err.message : '打开对话失败'
  }
}

/** 把路径记到当前作用域下（已存在则不动），并更新当前目录。 */
function directoryTouched(path: string, requested: string): void {
  workspace.value = path
  const key = directoryKey(requested)
  const id = workspaceId.value
  if (id) {
    spaces.setCurrentDirectory(id, key)
    if (!spaces.directories(id).includes(key)) {
      directories.value = spaces.addDirectory(id, key)
      void spaces.rememberGit(id, [key])
    } else {
      directories.value = spaces.directories(id)
    }
    return
  }
  // 未分组作用域：只记在本机未分组列表里。
  spaces.setUngroupedCurrentDirectory(key)
  if (key && !spaces.ungroupedDirectories().includes(key)) spaces.addUngrouped(key)
  directories.value = spaces.ungroupedDirectories()
}

/** 进入作用域时恢复上次目录；没有目录时用空串（不再自动兜底默认目录）。 */
async function restoreDirectory(): Promise<string> {
  const id = workspaceId.value
  const saved = id ? spaces.currentDirectory(id) : spaces.ungroupedCurrentDirectory()
  const target = saved || ''
  try {
    const path = await window.api!.loop.setWorkspace(target)
    if (id) spaces.setCurrentDirectory(id, path)
    else spaces.setUngroupedCurrentDirectory(path)
    return path
  } catch {
    return target
  }
}

/**
 * 当前作用域下的目录列表：分组目录 / 未分组目录。
 * 不再自动塞默认目录——分组只是目录容器，没有目录时由侧栏引导用户新增。
 */
async function ensureDirectories(): Promise<string[]> {
  const id = workspaceId.value
  if (!id) return spaces.ungroupedDirectories()
  const existing = spaces.directories(id)
  if (existing.length) {
    // 单目录时代的旧键在读取时已并入列表，这里写回一次把旧键清掉。
    spaces.setDirectories(id, existing)
  }
  return spaces.directories(id)
}

/**
 * 切换当前目录。若目标目录属于另一个分组（含未分组），改路由的 workspaceId
 * 让页面按新作用域重挂载；同作用域内只切当前目录。
 */
async function selectDirectory(path: string): Promise<void> {
  if (!window.api?.loop) {
    errorText.value = '工作目录只能在桌面端切换'
    return
  }
  const key = directoryKey(path)
  const targetGroupId = groupIdOfDirectory(key)
  if (targetGroupId !== activeGroupId.value) {
    const query: Record<string, string> = { ...(route.query as Record<string, string>) }
    delete query.workspaceId
    delete query.ungrouped
    if (targetGroupId) query.workspaceId = String(targetGroupId)
    else query.ungrouped = '1'
    await router.replace({ name: 'chat', query })
    return
  }
  const generation = bootGeneration
  const id = workspaceId.value
  try {
    const next = await window.api.loop.setWorkspace(key)
    if (disposed || generation !== bootGeneration) return
    workspace.value = next
    if (id) {
      directories.value = spaces.addDirectory(id, key)
      spaces.setCurrentDirectory(id, key)
    } else {
      spaces.setUngroupedCurrentDirectory(key)
      directories.value = spaces.ungroupedDirectories()
    }
    await refreshWorkspaces()
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    errorText.value = err instanceof Error ? err.message : '切换工作目录失败'
  }
}

/**
 * 目录栏点击：切目录后优先打开这个目录里最新的一条对话。
 *
 * 目录就是会话的分组，点它的人多半是想接着上次的活干，而不是面对空白新对话；
 * 目录里还没有会话时才退化成新对话。不挡「当前会话正在跑」：运行在 chatRunStore 里，
 * 切目录只是换个视图，后台的流继续跑，回来还能看到实时过程。
 */
async function onSelectDirectory(path: string): Promise<void> {
  await selectDirectory(path)
  const target = directoryKey(path)
  // 切换失败（路径不存在 / 主进程拒绝）就保持原样，别把当前会话切没了
  if (directoryKey(workspace.value) !== target) return
  const latest = currentConversations.value
    .slice()
    .sort((a, b) =>
      (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
    )[0]
  if (!latest) {
    startNew()
    return
  }
  if (latest.id === activeId.value) return
  await openConversation(latest.id)
}

/** 目录栏的文件夹图标：在系统文件管理器中打开源文件夹，不切换当前目录。 */
async function onOpenDirectory(path: string): Promise<void> {
  const target = path.trim() || workspace.value.trim()
  if (!target) return
  const res = await fileService.openInFolder(target, '')
  if (!res.ok) errorText.value = res.error ? `打开文件夹失败：${res.error}` : '打开文件夹失败'
}

/** 选择分组：-1=未分组，>=1=分组 id，undefined=取消。 */
const groupPickOpen = ref(false)
const groupPickPath = ref('')
const groupPickValue = ref<string | number>(-1)
let groupPickResolve: ((value: number | null | undefined) => void) | null = null
const groupPickOptions = computed<SelectOption[]>(() => [
  ...spaces.items.map((item) => ({ label: item.name || `分组 #${item.id}`, value: item.id })),
  { label: '未分组', value: -1 }
])

function promptPickGroup(path: string): Promise<number | null | undefined> {
  groupPickPath.value = path
  groupPickValue.value = activeGroupId.value ?? -1
  groupPickOpen.value = true
  return new Promise((resolve) => {
    groupPickResolve = resolve
  })
}

function confirmGroupPick(): void {
  const value = groupPickValue.value
  groupPickResolve?.(value === -1 ? null : Number(value))
  groupPickResolve = null
  groupPickOpen.value = false
}

function cancelGroupPick(): void {
  groupPickResolve?.(undefined)
  groupPickResolve = null
  groupPickOpen.value = false
}

/** 把目录加入某个分组（默认当前作用域）；未分组则记到本机未分组列表。 */
async function onAddDirectory(seed = ''): Promise<void> {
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
  const targetGroupId = await promptPickGroup(path)
  if (targetGroupId === undefined) return
  if (targetGroupId === null) {
    spaces.addUngrouped(path)
  } else {
    spaces.moveDirectory(path, groupIdOfDirectory(path), targetGroupId)
  }
  await refreshWorkspaces()
  await selectDirectory(path)
  startNew()
}

/** 从所在分组/未分组移除目录；只是取消登记，不会删除本机文件。 */
async function onDropDirectory(path: string): Promise<void> {
  const key = directoryKey(path)
  const id = workspaceId.value
  if (id) {
    directories.value = spaces.removeDirectory(id, path)
  } else {
    spaces.removeUngrouped(path)
    directories.value = spaces.ungroupedDirectories()
  }
  if (directoryKey(workspace.value) === key) {
    const next = id ? spaces.currentDirectory(id) : spaces.ungroupedCurrentDirectory()
    if (next) await selectDirectory(next)
    startNew()
  }
}

function startNew(): void {
  activeId.value = null
  // 新对话不预设智能体：由用户选择，不选就交给服务端默认。
  agentId.value = ''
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
    chatRuns.setItems(conversationId, messagesToTimeline(detail.messages))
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
      // 删掉会话就顺手中止它的后台运行，别留下跑向已删除会话的流。
      chatRuns.forget(id)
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

/** 目录弹窗确认：已登记的目录只刷新名称，新目录再询问分组后加入并切过去。 */
async function onWorkspaceCreated(entry: { path: string }): Promise<void> {
  await refreshWorkspaces()
  const alreadyGrouped = groupIdOfDirectory(entry.path) !== null
  const alreadyUngrouped = spaces.ungroupedDirectories().includes(entry.path)
  if (alreadyGrouped || alreadyUngrouped) {
    // 编辑已有目录时顺手补一次 Git 地址，之前没探测到也不会被覆盖。
    const id = groupIdOfDirectory(entry.path)
    if (id) void spaces.rememberGit(id, [entry.path])
    return
  }
  await onAddDirectory(entry.path)
}

/** 打开新建分组弹窗。 */
function openGroupCreate(): void {
  editingGroup.value = null
  groupDialogOpen.value = true
}

/** 分组创建成功：切到该分组。 */
async function onGroupCreated(group: Workspace): Promise<void> {
  await spaces.load()
  await router.replace({ name: 'chat', query: { workspaceId: String(group.id) } })
}

/** 目录「移动到分组」：更新绑定，必要时把当前视图切到目标作用域。 */
async function onMoveDirectory(
  path: string,
  toGroupId: number | null,
  fromGroupId: number | null
): Promise<void> {
  spaces.moveDirectory(path, fromGroupId, toGroupId)
  await refreshWorkspaces()
  const active = directoryKey(workspace.value) === directoryKey(path)
  if (active) {
    // 当前目录被移走：跟着它进目标分组（或未分组）。
    await selectDirectory(path)
  }
}

async function send(text: string, attachments: ChatAttachmentInput[] = []): Promise<void> {
  // 正在建会话：还没有会话 id，没地方排队，先把内容放回输入框。
  if (creating.value) {
    restoreComposer(text)
    return
  }
  // 只发送输入框里仍然保留的引用；用户删掉 `path:行号` 后对应代码块不再混进消息。
  const contexts = composerContexts.value.filter((block) => text.includes(contextHeader(block)))
  if (!text && contexts.length === 0) return
  if (!spaceReady.value) {
    errorText.value = '请先在主窗口选择一个分组或目录'
    restoreComposer(text)
    return
  }
  errorText.value = ''
  if (!modelId.value) {
    errorText.value = '先选择一个模型'
    restoreComposer(text)
    return
  }
  if (!workspace.value) {
    errorText.value = '先选择工作目录'
    restoreComposer(text)
    return
  }
  // 引用头就地展开成代码块：消息里每条引用只出现一次，不会和草稿里的胶囊重复
  const content = inlineContexts(text, contexts)
  const title = text ? text.slice(0, 24) : `查看 ${contexts[0]?.name || '代码'}`
  const generation = bootGeneration
  const selectedSpace = scopeId.value

  // 当前会话还在生成，或队里已有积压：排到队尾，按顺序发，不打断正在跑的那一轮。
  if (activeId.value) {
    const conversationId = activeId.value
    const running = runStore.statusOf(conversationId) === 'running'
    const queued = chatRuns.queueOf(conversationId).length > 0
    if (running || queued) {
      lastSendText.value[conversationId] = text
      chatRuns.enqueue(conversationId, {
        content,
        title,
        workspace: workspace.value,
        agentId: effectiveAgentId(),
        modelId: modelId.value ?? undefined,
        attachments
      })
      composerContexts.value = []
      // 队列有积压但当前没在跑（上一轮失败/停止留下的）：先把队首发出去。
      if (!running) chatRuns.drainQueue(conversationId)
      stickToBottom(true)
      return
    }
  }

  // 建会话这一段才算「发送中」：拿到 id 后运行状态由 runStore 接管，
  // 这样第一个会话还在跑时，在同一个目录里新建的会话照样能发出去。
  creating.value = true
  try {
    if (!activeId.value) {
      const created = await createConversation({
        modelId: modelId.value,
        clientId: session.clientId,
        title,
        workspace: workspace.value,
        workspaceId: selectedSpace
      })
      if (disposed || generation !== bootGeneration) return
      conversations.value = [created, ...conversations.value]
      activeId.value = created.id
      // 新会话落库后把实际生效的智能体记到这条会话名下。
      rememberConversationAgent(created.id, effectiveAgentId())
    }
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    reportSendError(err instanceof Error ? err.message : '发送失败', text)
    return
  } finally {
    creating.value = false
  }

  const conversationId = activeId.value
  lastSendText.value[conversationId] = text
  composerContexts.value = []
  try {
    // 流交给运行中心：切会话、切空间都不打断，侧栏按 runStore 显示 loading / 绿点。
    // 注意这里只是本页这次调用的等待，不构成对输入框的占用：别的会话/新会话不受影响。
    const outcome = await chatRuns.start({
      conversationId,
      workspace: workspace.value,
      prompt: content,
      content,
      agentId: effectiveAgentId(),
      modelId: modelId.value ?? undefined,
      attachments
    })
    if (outcome.error && outcome.error !== '已停止') {
      reportSendError(outcome.error, text, conversationId)
    } else {
      closeSendError()
    }
    const current = conversations.value.find((item) => item.id === conversationId)
    if (current && outcome.title) current.title = outcome.title
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    reportSendError(err instanceof Error ? err.message : '发送失败', text)
  } finally {
    if (!disposed && generation === bootGeneration) stickToBottom(true)
  }
}

/** 停止当前会话的运行；后台别的会话不受影响。重复点击由运行中心忽略。 */
function stop(): void {
  if (activeId.value) chatRuns.stop(activeId.value)
}

async function resumeWithAnswer(payload: QuestionAnswerPayload): Promise<void> {
  if (!modelId.value) throw new Error('先选择一个模型')
  if (!activeId.value) throw new Error('当前没有会话，无法提交')
  if (sending.value) throw new Error('这个会话正在运行')
  const generation = bootGeneration
  const conversationId = activeId.value
  const outcome = await chatRuns.start({
    conversationId,
    workspace: workspace.value,
    content: '',
    agentId: effectiveAgentId(),
    modelId: modelId.value ?? undefined,
    toolResults: [
      {
        toolCallId: payload.toolCallId,
        name: 'AskQuestion',
        result: JSON.stringify({ answers: payload.answers })
      }
    ]
  })
  if (outcome.error && outcome.error !== '已停止') errorText.value = outcome.error
  const current = conversations.value.find((item) => item.id === conversationId)
  if (current && outcome.title) current.title = outcome.title
  if (disposed || generation !== bootGeneration) return
  const answered = chatRuns
    .itemsOf(conversationId)
    .find(
      (item): item is Extract<TimelineItem, { kind: 'tool' }> =>
        item.kind === 'tool' && item.id === payload.toolCallId
    )
  if (answered?.question?.status === 'pending') {
    answered.question.error = '答案没有写入这一轮'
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

/** 时间轴有新内容（新消息 / 流式增量）就贴底，和原来跟着流滚的行为一致。 */
watch(timeline, () => {
  if (!disposed) stickToBottom()
})

/**
 * 是否贴着底部：只有本来就跟着底部的滚动才自动贴底。
 * 解锁以「用户意图」为准（向上滚轮 / 拖 / PageUp），不靠距离测量——
 * 测量总比 wheel 事件晚一帧，这一帧里贴底已经把 scrollTop 拉回去了，用户就有了「滚不动」的手感。
 */
const atBottom = ref(true)
let stickFrame = 0
let scrollFrame = 0
/** 这次滚动是我们自己写 scrollTop 造成的，别当成用户想离开底部 */
let programmaticScroll = false

/** 取消本帧已排队的贴底：用户一旦表态要看历史，就不能再被拉回去。 */
function cancelStick(): void {
  if (stickFrame) {
    cancelAnimationFrame(stickFrame)
    stickFrame = 0
  }
}

/** 向上滚 = 明确要看历史：立刻解锁并撤掉排队的贴底；向下滚到底部时再恢复跟随。 */
function onWheelIntent(event: WheelEvent): void {
  if (event.deltaY < 0) {
    atBottom.value = false
    cancelStick()
  }
}

/** 滚动事件只做「下一帧量一次」，别在滚动回调里直接读 scrollHeight 触发同步布局。 */
function onScrollerScroll(): void {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    const pane = scroller.value
    if (!pane) return
    if (programmaticScroll) {
      programmaticScroll = false
      return
    }
    // 阈值取小：滚轮一格约 40–120px，用 80px 会把一次「想往上翻」的滚动当成还在底部。
    atBottom.value = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 16
  })
}

/**
 * 贴底：合并到一帧里只做一次。
 * 以前每个流式增量都 nextTick 后读一次 scrollHeight，长会话里等于每来一小段就强制一次同步布局；
 * 现在一帧最多一次，滚动明显更稳。
 * force 用于打开会话、发送完这类必须回到底部的场景。
 */
function stickToBottom(force = false): void {
  if (!force && !atBottom.value) return
  if (stickFrame) return
  stickFrame = requestAnimationFrame(() => {
    stickFrame = 0
    const pane = scroller.value
    if (!pane) return
    // 这一帧里用户可能已经往上滚了，落笔前再确认一次。
    if (!force && !atBottom.value) return
    const before = pane.scrollTop
    pane.scrollTop = pane.scrollHeight
    if (pane.scrollTop !== before) programmaticScroll = true
    atBottom.value = true
  })
}

/** 往上展开更早的记录：把新增的高度补进 scrollTop，视口停在原处而不是跳到顶部。 */
async function onLoadEarlier(): Promise<void> {
  const pane = scroller.value
  if (!pane) return
  const beforeHeight = pane.scrollHeight
  const beforeTop = pane.scrollTop
  await nextTick()
  pane.scrollTop = beforeTop + (pane.scrollHeight - beforeHeight)
  onScrollerScroll()
}

function numberOrNull(value: string | null): number | null {
  if (!value) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}
</script>

<template>
  <div ref="rootRef" class="flex h-full min-h-0 text-[var(--ec-fg)]">
    <WorkspaceNav v-if="isChat" active="chat" :has-group="Boolean(activeGroupId)" />
    <DirectorySidebar
      v-if="isChat"
      :groups="sidebarGroups"
      :ungrouped="ungroupedDirs"
      :workspace="workspace"
      :active-group-id="activeGroupId"
      :workspace-names="workspaceNames"
      @create="createConversationFromNav(workspace)"
      @select="onSelectDirectory"
      @open="onOpenDirectory"
      @edit="openWorkspaceEdit"
      @add-directory="openWorkspaceDialog()"
      @add-folder="openWorkspaceDialog"
      @drop-directory="onDropDirectory"
      @add-group="openGroupCreate"
      @move-directory="onMoveDirectory"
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
            ref="conversationAnchor"
            type="button"
            class="relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors"
            :class="
              conversationOpen
                ? 'bg-[var(--ec-canvas-inset)] text-[var(--ec-fg)]'
                : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]'
            "
            title="会话列表（当前目录）"
            aria-label="会话列表"
            :aria-expanded="conversationOpen"
            @click="conversationOpen = !conversationOpen"
          >
            <HistoryIcon width="16" height="16" />
            <span
              v-if="conversationOpen"
              class="absolute -bottom-0.5 left-1/2 h-0.5 w-3 -translate-x-1/2 rounded-full bg-[var(--ec-accent)]"
            />
          </button>
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            title="代码编辑器（当前目录）"
            :disabled="!workspace"
            @click="onQuickAction('editor')"
          >
            <CodeIcon width="16" height="16" />
          </button>
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            title="Git 源代码管理（当前目录）"
            :disabled="!workspace"
            @click="onQuickAction('git')"
          >
            <GitBranchIcon width="16" height="16" />
          </button>
          <button
            type="button"
            data-todo-anchor
            class="relative flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            title="待办"
            @click="openTodoOverlay()"
          >
            <CheckSquareIcon width="16" height="16" />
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
            <TerminalPromptIcon width="16" height="16" />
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
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref="scroller"
          class="min-h-0 flex-1 overflow-auto [overflow-anchor:none]"
          @wheel.passive="onWheelIntent"
          @scroll.passive="onScrollerScroll"
        >
          <ChatTimeline
            :items="timeline"
            :sending="sending"
            :conversation-id="activeId ?? undefined"
            :skill-names="agentSkills.map((skill) => skill.name)"
            :skills="agentSkills"
            @refresh-skills="onRefreshSkills"
            @reload-agents="reloadAgents"
            @answer="onAnswerQuestion"
            @edit-send="editAndSend"
            @open-ref="openEditorAt"
            @load-earlier="onLoadEarlier"
          />
        </div>
      </div>
      <!-- 发送失败浮窗：压在输入框上方，可复制、可反馈；原文已回填到输入框 -->
      <RunErrorBanner
        v-if="sendError"
        :text="sendError.text"
        :prompt="sendError.prompt"
        :restored="!!sendError.prompt && composerDraft.trim() === sendError.prompt.trim()"
        :feedback-state="sendErrorFeedback"
        :feedback-error="sendErrorFeedbackText"
        @close="closeSendError"
        @feedback="feedbackSendError"
      />
      <!-- 排队中的消息：当前这一轮没结束时先排着，跑完自动发 -->
      <div v-if="queuedMessages.length" class="px-4 pt-2">
        <div class="mx-auto flex max-w-3xl flex-col gap-1">
          <div
            v-for="item in queuedMessages"
            :key="item.id"
            class="flex items-center gap-2 rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-canvas-inset)] px-2.5 py-1.5 text-xs"
          >
            <span class="shrink-0 text-[var(--ec-fg-muted)]">待发送</span>
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left text-[var(--ec-fg)]"
              :title="`${item.content}\n\n点击收回输入框重新编辑`"
              @click="pullQueued(item)"
            >
              {{ item.content }}
            </button>
            <button
              type="button"
              class="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
              title="移出队列"
              aria-label="移出队列"
              @click="removeQueued(item.id)"
            >
              <XIcon class="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>
      <ChatComposer
        ref="composerRef"
        v-model:model-id="modelId"
        :agent-id="agentId"
        :agents="agents"
        :models="models"
        :sending="sending"
        :stopping="stopping"
        :skills="agentSkills"
        :agents-loading="agentsLoading"
        :agents-error="agentsError"
        :seed="composerSeed"
        :seed-key="composerSeedKey"
        @send="send"
        @draft-change="onDraftChange"
        @update:agent-id="onAgentSelect"
        @stop="stop"
        @open-ref="openEditorAt"
        @quick-action="onQuickAction"
        @refresh-skills="onRefreshSkills"
        @reload-agents="reloadAgents"
      />
    </section>
    <ConversationPopover
      v-if="isChat"
      v-model:show="conversationOpen"
      :anchor="conversationAnchor"
      :conversations="currentConversations"
      :active-id="activeId"
      :workspace="workspace"
      :default-workspace="defaultWorkspace"
      :runs="runStore.runs"
      @select="selectConversation"
      @create="createConversationFromNav(workspace)"
      @rename="openRename"
      @remove="removeConversation"
      @acknowledge="runStore.acknowledge"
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
    <WorkspaceEditorDialog
      v-model:show="groupDialogOpen"
      :workspace="editingGroup"
      @created="onGroupCreated"
    />
    <UiDialog
      :show="groupPickOpen"
      title="添加到分组"
      width="26rem"
      :mask-closable="true"
      @update:show="cancelGroupPick"
    >
      <div class="flex flex-col gap-3">
        <p class="truncate text-xs text-[var(--ec-fg-muted)]" :title="groupPickPath">
          {{ groupPickPath }}
        </p>
        <label class="block">
          <span class="text-xs text-[var(--ec-fg-muted)]">所属分组</span>
          <UiSelect v-model="groupPickValue" class="mt-1" :options="groupPickOptions" />
        </label>
      </div>
      <template #footer>
        <UiButton @click="cancelGroupPick">取消</UiButton>
        <UiButton type="primary" @click="confirmGroupPick">确定</UiButton>
      </template>
    </UiDialog>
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
