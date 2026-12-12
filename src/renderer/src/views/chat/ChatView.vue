<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import XIcon from '@/components/icons/XIcon.vue'
import PanelRightIcon from '@/components/icons/PanelRightIcon.vue'
import { useRoute, useRouter } from 'vue-router'
import { listModels, listRunnableAgents, type AgentItem, type ModelItem } from '@/api/catalog'
import { modelCatalogRevision } from '@/lib/modelCatalog'
import { listLlmPresets } from '@/api/llm'
import { answerQuestion, steerRun } from '@/api/chat'
import type { SkillOption } from './skillSlash'
import type { TerminalSessionInfo } from '@shared/terminal'
import SchedulePanel from '@/views/schedules/SchedulePanel.vue'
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
import { useChatRunStore, type QueuedChat } from '@/stores/chatRunStore'
import { routeWorkspaceId, setWorkspaceDirectories } from '@/api/workspaces'
import { feedbackState, useDialog, useMessage } from '@/components/ui/feedback'
import WorkspaceDialog from '@/components/WorkspaceDialog.vue'
import WorkspaceEditorDialog from '@/components/WorkspaceEditorDialog.vue'
import NewProjectDialog, { type NewProjectResult } from './components/NewProjectDialog.vue'
import type { Workspace } from '@/api/workspaces'
import { finishScheduledRun, takePendingRun } from '@/views/schedules/runner'
import { submitChatErrorFeedback } from '@/api/feedback'
import { messagesToTimeline } from './applyEvent'
import ChatComposer from './components/ChatComposer.vue'
import MainTabBar from './components/MainTabBar.vue'
import GitPanel from '@/components/devedit/git/GitPanel.vue'
import WorkspaceTabView from '@/components/detail/WorkspaceTabView.vue'
import RunErrorBanner from './components/RunErrorBanner.vue'
import ChatTimeline from './components/ChatTimeline.vue'
import OverlayScrollbar from '@/components/ui/OverlayScrollbar.vue'
import DirectorySidebar, { type DirectoryActivityData } from './components/DirectorySidebar.vue'
import GroupPickDialog from './components/GroupPickDialog.vue'
import SidebarColumn from '@/components/SidebarColumn.vue'
import RenameDialog from './components/RenameDialog.vue'
import DetailPanel from '@/components/detail/DetailPanel.vue'
import { useProcessManagerStore } from '@/stores/processManagerStore'
import { useDetailPanelStore } from '@/stores/detailPanelStore'
import { useTerminalStore } from '@/stores/terminalStore'
import { useRunStore } from '@/stores/runStore'
import { useRunBoardStore } from '@/stores/runBoardStore'
import { useActivityStore } from '@/stores/activityStore'
import { useUiStore } from '@/stores/uiStore'
import { fileService } from '@/lib/fileService'
import { folderLabel } from '@/lib/workspaceLabel'
import { contextHeader, inlineContexts, mergeContextBlocks } from '@shared/editorSearch'
import type { EditorContextBlock, EditorLineRef } from '@shared/editor'
import type { QuestionAnswerPayload, TimelineItem } from './types'
import { expandMentions, mentionMarkup, parseMentions } from './agentMention'
import { hiddenRegistry } from '@/lib/hiddenConversations'

/** macOS 的标题栏收进了内容区：顶栏空白处要能拖着走窗口，其它平台用系统标题栏。 */
const mac = /Mac/i.test(navigator.userAgent)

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
/** 思考档位显示名与上下文窗口候选：都来自服务端 presets，前端不再内置。 */
const effortLabels = ref<Record<string, string>>({})
const contextWindows = ref<Array<{ value: number; label: string }>>([])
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

/**
 * 会话 → 自动召唤的智能体。和主智能体分开记：主智能体永远是会话创建时定的那个
 * （新会话就是服务端默认），这里记的是「每条消息都顺手 @ 它」的那一个。
 */
const SUMMON_AGENT_KEY = 'everycode.conversationSummonAgentId'

function summonAgentStorageKey(): string {
  return `${SUMMON_AGENT_KEY}:${session.apiBase}:${session.clientId}`
}

function readSummonAgentIds(): Record<string, string> {
  try {
    const raw = localStorage.getItem(summonAgentStorageKey())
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

const summonAgentIds = ref<Record<string, string>>(readSummonAgentIds())
/** 当前会话（或新会话草稿）的自动召唤目标。 */
const summonAgentId = ref('')

function summonAgentForConversation(id: number | null): string {
  const stored = id ? summonAgentIds.value[String(id)] || '' : ''
  return stored && agents.value.some((agent) => agent.agentId === stored) ? stored : ''
}

function rememberSummonAgent(id: number | null, value: string): void {
  if (!id) return
  const key = String(id)
  const next = { ...summonAgentIds.value }
  if (value.trim()) next[key] = value.trim()
  else delete next[key]
  summonAgentIds.value = next
  localStorage.setItem(summonAgentStorageKey(), JSON.stringify(next))
}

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
    agents.value = await listRunnableAgents()
    // 选中的智能体可能已不可见：清掉选择，回到跟随服务端默认。
    if (!effectiveAgentId()) agentId.value = ''
    loadAgentSkills(currentAgentDbId.value, true)
  } catch (err) {
    agentsError.value = err instanceof Error ? err.message : '智能体列表加载失败'
  } finally {
    agentsLoading.value = false
  }
}

/**
 * 输入框里选了智能体：记成这条会话的自动召唤目标（相当于每条消息都 @ 它）。
 * 主智能体不动：新会话固定跟着服务端默认，老会话沿用创建时记下的那个。
 */
function onSummonSelect(value: string): void {
  summonAgentId.value = value
  rememberSummonAgent(activeId.value, value)
}

const modelId = ref<number | null>(numberOrNull(localStorage.getItem('everycode.modelId')))
const workspace = ref('')
/** 作品根目录（新项目的存放位置）。只在内部用来识别旧数据，不展示给用户。 */
const projectsRoot = ref('')
/** 当前空间下的本机目录；目录只是空间里的分组，归属由空间决定。 */
const directories = ref<string[]>([])
const NAMES_KEY = 'everycode.workspace-names'
function namesStorageKey(): string {
  return `${NAMES_KEY}:${session.apiBase}:${session.clientId}`
}
/** 同步读本机缓存：页面按分组重挂载时先拿到名字，避免列表先显示成日期文件夹名。 */
function readCachedWorkspaceNames(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(namesStorageKey()) || '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}
const workspaceNames = ref<Record<string, string>>(readCachedWorkspaceNames())
watch(
  workspaceNames,
  (value) => {
    try {
      localStorage.setItem(namesStorageKey(), JSON.stringify(value))
    } catch {
      // 缓存失败不影响功能。
    }
  },
  { deep: true }
)
/** 新建项目弹窗：选分组、项目名与可选 Git 地址。 */
const newProjectOpen = ref(false)
const newProjectSeed = ref('')
/** 编辑项目弹窗（只改显示名）：复用 WorkspaceDialog 的 edit 模式。 */
const workspaceDialogOpen = ref(false)
const workspaceDialogSeed = ref('')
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
/** 会话真实时间轴（运行中心持有）。插话浮层在下面单独叠加。 */
const rawTimeline = computed(() => (activeId.value ? chatRuns.itemsOf(activeId.value) : []))
/**
 * 渲染用时间轴 = 真实时间轴 + 尚未进历史的插话气泡。
 *
 * 运行中插话的 user 消息要等服务端在步边界注入、本轮落库后才出现在历史里。
 * 在它前面先以气泡形式显示出来，用户才有「发出去了」的反馈；历史里出现这条消息后
 * 浮层自动撤掉，二者不会同时出现（去重在运行中心里按投递时的锚点做）。
 */
const timeline = computed<TimelineItem[]>(() => {
  if (!activeId.value) return rawTimeline.value
  // SDK 刷回来的历史不带插话标记：已经落库的插话按 id 补回「插话」标签。
  const landedIds = chatRuns.landedSteerIdsOf(activeId.value)
  const base = landedIds.length
    ? rawTimeline.value.map((item) =>
        item.kind === 'user' && !item.steer && landedIds.includes(item.id)
          ? { ...item, steer: true }
          : item
      )
    : rawTimeline.value
  const pending = chatRuns.pendingSteersOf(activeId.value)
  if (!pending.length) return base
  const extra: TimelineItem[] = pending.map((item) => ({
    kind: 'user',
    id: `steer-${item.id}`,
    text: item.text,
    steer: true,
    steerPending: true,
    steerInjected: item.injected
  }))
  return [...base, ...extra]
})
/**
 * 只有「当前这个会话正在跑」才置灰输入框。
 * 别的会话在跑不影响这里：运行状态一律按 activeId 查 runStore，
 * 新建会话期间再由 creating 兜住（这时还没有 id 可查）。
 */
const sending = computed(() => creating.value || runStore.statusOf(activeId.value) === 'running')
/**
 * 发送键 loading：点下去到这条消息真的出现在时间轴之间。
 * 建会话/建连慢的时候光看「停止生成」会以为没发出去，所以先转圈，气泡上屏再交回停止键。
 */
const posting = ref(false)
/** 点发送那一刻时间轴里已有的用户气泡数；多出来一条就算这条消息上屏了。 */
let postingBaseline = 0
let postingTimer: ReturnType<typeof setTimeout> | null = null
function beginPosting(): void {
  postingBaseline = timeline.value.filter((item) => item.kind === 'user').length
  posting.value = true
  if (postingTimer) clearTimeout(postingTimer)
  // 兜底：建连一直不回来、气泡也没出现，别把发送键永远锁在 loading。
  postingTimer = setTimeout(endPosting, 20000)
}
function endPosting(): void {
  posting.value = false
  if (postingTimer) {
    clearTimeout(postingTimer)
    postingTimer = null
  }
}
watch(
  timeline,
  (items) => {
    if (!posting.value) return
    if (items.filter((item) => item.kind === 'user').length > postingBaseline) endPosting()
  },
  { flush: 'post' }
)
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
/** 会话落库后主智能体就定了：输入框只展示徽章，@ 才是临时借力的入口。 */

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
function pullQueued(item: QueuedChat): void {
  composerSeed.value = item.content
  composerSeedKey.value += 1
  removeQueued(item.id)
}

/**
 * 待发送条目「立即发送」：不打断本轮，直接注入当前运行。
 *
 * 插话接口只收正文，附件带不过去：带附件的条目留在队列里并说明原因，
 * 免得用户以为发出去了、附件却悄悄丢了。
 */
async function steerQueued(item: QueuedChat): Promise<void> {
  const conversationId = activeId.value
  if (!conversationId) return
  const queued = chatRuns.queueOf(conversationId).find((entry) => entry.id === item.id)
  if (!queued) return
  if (queued.attachments?.length) {
    message.warning('带附件的消息不能插话，已保留在队列里，等本轮结束自动发出')
    return
  }
  try {
    await steerRun(conversationId, queued.content)
    removeQueued(item.id)
    // 带上原队列条目的全部字段：没赶上步边界时运行中心会把它原样放回队列。
    chatRuns.pushSteer(conversationId, {
      text: queued.content,
      content: queued.content,
      title: queued.title,
      workspace: queued.workspace,
      agentId: queued.agentId,
      modelId: queued.modelId,
      reasoningEffort: queued.reasoningEffort,
      contextLimit: queued.contextLimit
    })
    stickToBottom(true)
  } catch (err) {
    // 失败就留在队列里，下一轮照常发出，不需要用户再操作。
    message.warning(err instanceof Error ? err.message : '插话失败，已保留在队列')
  }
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
/** 会话浮层开关，锚点是工具条上的历史图标按钮。 */
/** 历史图标按钮的锚点：模板 ref 直接拿到元素，浮层按它的矩形定位。 */
/** 右侧详情面板（浏览器 / 文件夹 / 终端）。 */
const detailPanelStore = useDetailPanelStore()

/**
 * 主区域页签：对话 / 任务 / 编辑器 / Git。标题栏就是页签栏，「＋」在最后。
 * 所有页签都以「内容铺满主区域」的方式呈现，不再整页跳转到独立路由。
 * 页签只在本次会话里有意义，不持久化：重启回到对话。
 */
type MainTabId = 'chat' | 'schedules' | 'editor' | 'git'

const mainTabs = ref<{ id: MainTabId; label: string }[]>([{ id: 'chat', label: '对话' }])
const mainTab = ref<MainTabId>('chat')
/** 从「任务」深链接带进来的任务 id：切到任务页签时透传给面板选中。 */
const scheduleTaskId = ref('')

const editorRef = ref<InstanceType<typeof WorkspaceTabView> | null>(null)

/** 新增编辑器页签：已经开过就只切过去，避免出现两个同样的页签。 */
function openEditorTab(): boolean {
  if (!workspace.value) {
    message.warning('发一条消息后才有项目文件')
    return false
  }
  if (!mainTabs.value.some((tab) => tab.id === 'editor')) {
    mainTabs.value = [...mainTabs.value, { id: 'editor', label: '编辑器' }]
  }
  mainTab.value = 'editor'
  return true
}

/** 新增 Git 页签：已经开过就只切过去。 */
function openGitTab(): boolean {
  if (!workspace.value) {
    message.warning('发一条消息后才有项目文件')
    return false
  }
  if (!mainTabs.value.some((tab) => tab.id === 'git')) {
    mainTabs.value = [...mainTabs.value, { id: 'git', label: 'Git' }]
  }
  mainTab.value = 'git'
  return true
}

/**
 * 打开任务页签：和编辑器 / Git 一样在当前主区域里铺开，不跳独立页面。
 * 「任务」入口是页签栏里常驻的按钮（不在 mainTabs 数组里），切页签直接改 mainTab。
 * 深链接带进来的任务 id 落在 scheduleTaskId，透传给面板选中。
 */
function openSchedulesTab(taskId = ''): void {
  if (taskId) scheduleTaskId.value = taskId
  mainTab.value = 'schedules'
}

/** 任务面板里要回到对话（新建 / 运行 / 跳会话）：切回对话页签并带上对应 query。 */
function onScheduleOpenChat(query: {
  draft?: string
  conversation?: string
  run?: string
  workspaceId?: string
  ungrouped?: string
}): void {
  mainTab.value = 'chat'
  const next = { ...route.query }
  // 回对话时不再保留任务页签的深链接参数，避免又弹回任务页。
  delete next.tab
  delete next.task
  void router.replace({ name: 'chat', query: { ...next, ...query } })
}

/** 目录被移除/切空：编辑器 / Git / 任务页签没有可用的工作区，收回并回到对话。 */
watch(workspace, (next) => {
  if (next) return
  mainTabs.value = mainTabs.value.filter((tab) => tab.id === 'chat')
  mainTab.value = 'chat'
})
const terminalStore = useTerminalStore()
const runBoard = useRunBoardStore()
const activity = useActivityStore()
const ui = useUiStore()

/**
 * 目录下一级活动：待办数量 / 正在进行的会话 / 打开的终端，按目录归组。
 *
 * 数据分别来自任务列表（runner 统一刷新）、服务端运行看板、本机终端会话；
 * 只在有内容时才建这个目录的条目，侧栏据此决定哪块占位。
 */
const directoryActivity = computed<Record<string, DirectoryActivityData>>(() => {
  const map: Record<string, DirectoryActivityData> = {}
  const ensure = (path: string): DirectoryActivityData => {
    const key = directoryKey(path)
    if (!key) return { todos: 0, runs: [], terminals: [] }
    let entry = map[key]
    if (!entry) {
      entry = { todos: 0, runs: [], terminals: [] }
      map[key] = entry
    }
    return entry
  }

  // 待办任务（kind=daily）本身就是「还没做完的事」，按执行目录统计条数。
  for (const task of activity.tasks) {
    if (task.kind !== 'daily') continue
    if (!task.enabled) continue
    ensure(task.workspace).todos += 1
  }

  // 正在进行的会话：服务端看板是权威，本机 runStore 只补看板还没轮询到的那一小段。
  const seen = new Set<number>()
  for (const item of runBoard.runs) {
    if (item.status !== 'running' || !item.workspace) continue
    seen.add(item.conversationId)
    ensure(item.workspace).runs.push({
      conversationId: item.conversationId,
      title: item.title || `会话 ${item.conversationId}`
    })
  }
  for (const record of Object.values(runStore.runs)) {
    if (record.status !== 'running' || !record.workspace) continue
    if (seen.has(record.conversationId)) continue
    ensure(record.workspace).runs.push({
      conversationId: record.conversationId,
      title: `会话 ${record.conversationId}`
    })
  }

  // 打开的终端：还活着的会话按 cwd 归到目录下。
  for (const session of terminalStore.activeSessions) {
    if (!session.cwd) continue
    ensure(session.cwd).terminals.push({
      id: session.id,
      title: session.title,
      origin: session.origin
    })
  }

  return map
})

/** 汇总所有会盖住面板的浮层：它们出现时浏览器 WebContentsView 必须隐藏。 */
const detailSuspended = computed(
  () =>
    processManagerStore.open ||
    newProjectOpen.value ||
    workspaceDialogOpen.value ||
    groupDialogOpen.value ||
    renameOpen.value ||
    groupPickOpen.value ||
    feedbackState.confirm !== null
)
/**
 * 旧版本把作品根目录当成工作目录登记过。它只是容器，不再作为目录出现在侧栏，
 * 读到时顺手从本机缓存里清掉，避免老数据一直挂在目录栏顶上。
 */
function isLegacyProjectsRoot(path: string): boolean {
  const root = projectsRoot.value.trim().replace(/[\\/]+$/, '')
  if (!root) return false
  return path.trim().replace(/[\\/]+$/, '') === root
}

/** 一次性清掉缓存里登记过的作品根目录（分组与未分组都清）。 */
function pruneLegacyProjectsRoot(): void {
  if (!projectsRoot.value) return
  for (const item of spaces.items) {
    const list = spaces.directories(item.id)
    const kept = list.filter((dir) => !isLegacyProjectsRoot(dir))
    if (kept.length !== list.length) spaces.setDirectories(item.id, kept)
  }
  for (const dir of spaces.ungroupedDirectories()) {
    if (isLegacyProjectsRoot(dir)) spaces.removeUngrouped(dir)
  }
}

/** 侧栏显示名：项目目录用用户原话，其余用目录名。 */
const displayNames = computed<Record<string, string>>(() => {
  return { ...workspaceNames.value }
})

const devDirLabel = computed(() =>
  folderLabel(workspace.value, displayNames.value[workspace.value] || '')
)

/** 详情面板已提到独立窗口：主窗口里暂时不挂载停靠面板，避免两份 WebContentsView 抢状态。 */
const detailPoppedOut = computed(() => detailPanelStore.poppedOut)
/** 停靠面板句柄：从侧栏/活动行挂终端时要把面板从「历史会话」切到「更多」，否则标签被藏在背后。 */
const detailPanelRef = ref<{ showMore: () => void } | null>(null)
let offDetailClosed: (() => void) | null = null
let offDetailOpenFile: (() => void) | null = null
let offDetailSelectConversation: (() => void) | null = null
let offDetailRenameConversation: (() => void) | null = null
let offDetailRemoveConversation: (() => void) | null = null
let offDetailAcknowledgeRun: (() => void) | null = null

async function popOutDetail(): Promise<void> {
  if (!workspace.value) return
  const ok = await window.api?.detailWindow?.open({
    dir: workspace.value,
    width: detailPanelStore.width,
    dirLabel: devDirLabel.value,
    workspaceId: scopeId.value,
    conversationId: activeId.value
  })
  if (ok === false) return
  detailPanelStore.poppedOut = true
  // 面板弹出去时主进程已经把浏览器 view 搬到独立窗口（moveTabsHost），标签是同一批，
  // 不能再按 scope 关一遍：关掉之后独立窗口只能按 URL 重建，同 URL 的两个标签会
  // 换成新 id、激活态和顺序一起串位。这里只切换状态，什么都不销毁。
}

/** 在详情面板里挂到一个已存在的终端会话（独立窗口先收回，避免两份抢同一 pty）。 */
async function openTerminalInPanel(sessionId: string): Promise<void> {
  if (detailPanelStore.poppedOut) {
    await window.api?.detailWindow?.close()
    detailPanelStore.poppedOut = false
  }
  detailPanelStore.openTerminalSession(sessionId)
  // 只把终端登记进标签还不够：面板可能停在「历史会话」，用户会以为没打开。
  await nextTick()
  detailPanelRef.value?.showMore()
}

/** 只对「新出现」的 AI 后台会话自动开页签；启动时已有的历史会话不打扰。 */
const openedAiTerminals = new Set<string>()
let aiTerminalWatchReady = false

onMounted(async () => {
  await terminalStore.refresh()
  for (const session of terminalStore.sessions) openedAiTerminals.add(session.id)
  aiTerminalWatchReady = true
})

/** AI 在后台跑命令：直接把它镜像出来的只读终端页签展开，用户不用去小坞里找。 */
async function openAiTerminal(session: TerminalSessionInfo): Promise<void> {
  if (directoryKey(session.cwd) !== directoryKey(workspace.value)) return
  if (detailPanelStore.poppedOut) {
    await window.api?.detailWindow?.close()
    detailPanelStore.poppedOut = false
  }
  detailPanelStore.openTerminalSession(
    session.id,
    session.title,
    session.readonly ?? session.origin === 'ai'
  )
  // AI 刚起了后台命令：把面板切到「更多」视图，镜像终端才算真的「展开」。
  await nextTick()
  detailPanelRef.value?.showMore()
}

watch(
  () => terminalStore.sessions.map((session) => session.id).join('|'),
  () => {
    if (!aiTerminalWatchReady) return
    for (const session of terminalStore.sessions) {
      if (session.origin !== 'ai' || openedAiTerminals.has(session.id)) continue
      openedAiTerminals.add(session.id)
      void openAiTerminal(session)
    }
  }
)

// 切目录时独立窗口里的目录已经对不上了，直接收回，避免两边各看一个目录。
watch(workspace, (next, prev) => {
  if (prev && next !== prev && detailPoppedOut.value) {
    void window.api?.detailWindow?.close()
    detailPanelStore.poppedOut = false
  }
})

/**
 * 头部快捷入口与输入框 /git、/edit、/ps 共用。
 * 进程管理器是全局浮窗（不绑目录、不寄生在开发浮窗里），其余仍走开发浮窗。
 */
/** 切到主区域的编辑器页签：没有就建一个。 */
async function openWorkspacePanel(): Promise<boolean> {
  if (!openEditorTab()) return false
  await nextTick()
  return true
}

function onQuickAction(page: 'git' | 'editor' | 'processes'): void {
  if (page === 'processes') {
    processManagerStore.openPanel()
    return
  }
  if (page === 'editor') {
    void openWorkspacePanel()
    return
  }
  void openGitTab()
}

/** 在编辑器页签里打开某个文件。 */
async function onOpenFileInEditor(rel: string): Promise<void> {
  if (!(await openWorkspacePanel())) return
  editorRef.value?.openFile(rel)
}

/** 点击输入框里的 `路径:行号` 引用：打开编辑器页签并落到原位置。 */
async function openEditorAt(ref: EditorLineRef): Promise<void> {
  if (!(await openWorkspacePanel())) return
  editorRef.value?.openFile(ref.rel, {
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
/** 模型目录拉取序号：并发拉取时只接受最后一次发起的结果。 */
let modelFetchSeq = 0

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
    directories: spaces.directories(item.id).filter((dir) => !isLegacyProjectsRoot(dir))
  }))
)
const ungroupedDirs = computed(() =>
  spaces.ungroupedDirectories().filter((dir) => !isLegacyProjectsRoot(dir))
)
/** 输入框项目选择：和侧栏同口径（全部分组的目录 + 未分组），跨分组切换交给 selectDirectory 走路由。 */
const composerDirectories = computed(() => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const dir of [
    ...sidebarGroups.value.flatMap((group) => group.directories),
    ...ungroupedDirs.value
  ]) {
    if (seen.has(dir)) continue
    seen.add(dir)
    out.push(dir)
  }
  return out
})
/** 新建项目弹窗里的分组选项（不含归档分组）。 */
const newProjectGroups = computed(() =>
  spaces.items.map((item) => ({
    id: item.id,
    name: item.name || `分组 #${item.id}`,
    count: spaces.directories(item.id).length
  }))
)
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
 * 本轮执行参数：思考强度（空串 = 模型默认）与上下文窗口（0 = 模型上限）。
 * 和模型一样只记在本机，按会话恢复；发消息时随请求带上去。
 */
interface ConversationRunOptions {
  effort: string
  contextLimit: number
}
const CONVERSATION_RUN_OPTIONS_KEY = 'everycode.conversationRunOptions'

function conversationRunOptionsStorageKey(): string {
  return `${CONVERSATION_RUN_OPTIONS_KEY}:${session.apiBase}:${session.clientId}`
}

function readConversationRunOptions(): Record<string, ConversationRunOptions> {
  try {
    const raw = localStorage.getItem(conversationRunOptionsStorageKey())
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, ConversationRunOptions> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const row = value as Record<string, unknown> | null
      const effort = typeof row?.effort === 'string' ? row.effort : ''
      const limit = Number(row?.contextLimit)
      out[key] = { effort, contextLimit: Number.isFinite(limit) && limit > 0 ? limit : 0 }
    }
    return out
  } catch {
    return {}
  }
}

const conversationRunOptions = ref<Record<string, ConversationRunOptions>>(
  readConversationRunOptions()
)

/** 当前模型对象：用于把旧的档位 / 窗口收敛到新模型允许的范围内。 */
const currentModel = computed(() => models.value.find((item) => item.id === modelId.value) || null)

const reasoningEffort = ref<string>(localStorage.getItem('everycode.reasoningEffort') || '')
const contextLimit = ref<number>(numberOrNull(localStorage.getItem('everycode.contextLimit')) ?? 0)

/** 思考强度是否对当前模型仍然合法：不支持推理、或档位不在选项里就归空。 */
function effortAllowed(model: ModelItem | null, effort: string): boolean {
  if (!effort) return true
  if (!model?.reasoning) return false
  const options = model.reasoningOptions || []
  return options.length === 0 ? false : options.includes(effort)
}

/**
 * 上下文窗口对当前模型是否合法：只能缩小，不能超过模型上限，也不能在「不限制」时指定。
 * 可选值以服务端下发的候选为准——老选择若已从候选里下线，同样归零成「默认」，
 * 和下拉里看到的保持一致。候选列表为空（旧服务端）时不额外限制。
 */
function contextAllowed(model: ModelItem | null, limit: number): boolean {
  if (!limit) return true
  const max = model?.inputContextLimit ?? 0
  if (max <= 0 || limit > max) return false
  const candidates = contextWindows.value
  if (!candidates.length) return true
  return candidates.some((item) => item.value === limit)
}

/** 切换模型后把越界的档位 / 窗口收敛掉，避免发一个服务端会拒绝的请求。 */
function normalizeRunOptions(): void {
  const model = currentModel.value
  if (!effortAllowed(model, reasoningEffort.value)) reasoningEffort.value = ''
  if (!contextAllowed(model, contextLimit.value)) contextLimit.value = 0
}

/** 记下某条会话的档位与窗口；只写本机，不碰服务端。 */
function rememberConversationRunOptions(id: number | null, effort: string, limit: number): void {
  if (!id) return
  const key = String(id)
  const prev = conversationRunOptions.value[key]
  if (prev && prev.effort === effort && prev.contextLimit === limit) return
  const next = { ...conversationRunOptions.value, [key]: { effort, contextLimit: limit } }
  conversationRunOptions.value = next
  localStorage.setItem(conversationRunOptionsStorageKey(), JSON.stringify(next))
}

/** 切会话时恢复它自己的档位与窗口，再按当前模型收敛一次。 */
function restoreRunOptions(id: number | null): void {
  const saved = id ? conversationRunOptions.value[String(id)] : undefined
  reasoningEffort.value = saved?.effort || ''
  contextLimit.value = saved?.contextLimit || 0
  normalizeRunOptions()
}

watch(modelId, normalizeRunOptions)
watch([reasoningEffort, contextLimit], ([effort, limit]) => {
  localStorage.setItem('everycode.reasoningEffort', effort)
  localStorage.setItem('everycode.contextLimit', String(limit))
  rememberConversationRunOptions(activeId.value, effort, limit)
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

watch(
  () => activeId.value,
  (id) => {
    window.api?.detailWindow?.setActiveConversation(id)
  },
  { immediate: true }
)

onMounted(() => {
  // 面板常驻占着右侧，窗口贴边/超出屏幕时收回工作区，免得面板被挤到屏幕外。
  void window.api?.detailWindow?.ensureVisible()
  if (session.loggedIn) void initialize()
  // 打开就是输入框：进来可以直接打字，也覆盖「切作用域后页面重挂」的情况。
  focusComposer()
  offDetailClosed =
    window.api?.detailWindow?.onClosed(() => {
      // 独立窗口里改过的标签都在共享 localStorage 里，主窗口重读一次再挂载面板。
      if (workspace.value) detailPanelStore.reloadBucket(workspace.value)
      detailPanelStore.poppedOut = false
      // 独立窗口收回：主窗口的面板本就常驻，什么都不用做，只把标签重新对账。
    }) ?? null
  offDetailOpenFile =
    window.api?.detailWindow?.onOpenFile((rel) => {
      void onOpenFileInEditor(rel)
    }) ?? null
  offDetailSelectConversation =
    window.api?.detailWindow?.onSelectConversation((id) => {
      void selectConversation(id)
    }) ?? null
  offDetailRenameConversation =
    window.api?.detailWindow?.onRenameConversation((id) => {
      openRename(id)
    }) ?? null
  offDetailRemoveConversation =
    window.api?.detailWindow?.onRemoveConversation((id) => {
      void removeConversation(id)
    }) ?? null
  offDetailAcknowledgeRun =
    window.api?.detailWindow?.onAcknowledgeRun((id) => {
      runStore.acknowledge(id)
    }) ?? null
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
    effortLabels.value = {}
    contextWindows.value = []
    conversations.value = []
    // 换账号/换服务端：会话 id 会重复，记忆换一份。
    conversationAgentIds.value = readConversationAgentIds()
    conversationModelIds.value = readConversationModelIds()
    conversationRunOptions.value = readConversationRunOptions()
    startNew()
    if (session.loggedIn) void initialize()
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
      // 解析不到分组：按「未分组」作用域继续。
    } else if (!spaces.items.some((item) => item.id === workspaceId.value)) {
      errorText.value = '分组不存在或没有访问权限，请在侧栏重新选择目录'
      return
    }
    if (window.api?.loop) {
      projectsRoot.value = await window.api.loop.defaultWorkspace().catch(() => '')
      pruneLegacyProjectsRoot()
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
  offDetailClosed?.()
  offDetailClosed = null
  offDetailOpenFile?.()
  offDetailOpenFile = null
  offDetailSelectConversation?.()
  offDetailSelectConversation = null
  offDetailRenameConversation?.()
  offDetailRenameConversation = null
  offDetailRemoveConversation?.()
  offDetailRemoveConversation = null
  offDetailAcknowledgeRun?.()
  offDetailAcknowledgeRun = null
  // 运行不跟着页面走：切空间/切页签时流继续跑，回来还能接上。
})

watch(
  () => [
    route.query.draft,
    route.query.conversation,
    route.query.run,
    route.query.tab,
    route.query.task
  ],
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
  const [agentList, modelList, conversationList, presets] = await Promise.all([
    listRunnableAgents().catch((err: Error) => {
      agentsError.value = err.message || '智能体列表加载失败'
      return [] as AgentItem[]
    }),
    listModels().catch(() => []),
    listConversations(session.clientId, scopeId.value).catch((err: Error) => {
      errorText.value = err.message
      return [] as Conversation[]
    }),
    // 旧服务端没有这个接口时为空，档位显示英文原值、窗口列表为空（只能选默认）。
    listLlmPresets().catch(() => null)
  ])
  agentsLoading.value = false
  if (disposed || generation !== bootGeneration) return
  agents.value = agentList
  loadAgentSkills(currentAgentDbId.value, true)
  models.value = modelList
  effortLabels.value = presets?.effortLabels || {}
  contextWindows.value = presets?.contextWindows || []
  // 子会话（@ 召唤开出来的）真实存在但不该出现在用户的会话列表里。
  const hidden = hiddenRegistry(session.apiBase, session.clientId)
  conversations.value = conversationList
    .filter((item) => (item.workspaceId ?? 0) === scopeId.value)
    .filter((item) => !hidden.isHidden(item.id))
  if (disposed || generation !== bootGeneration) return
  // 进页面时按当前会话恢复；没记录过就留空，交给服务端默认智能体。
  agentId.value = agentForConversation(activeId.value)
  summonAgentId.value = summonAgentForConversation(activeId.value)
  if (!modelId.value && modelList[0]) modelId.value = modelList[0].id
  // 模型列表刚到位：把本机记下的档位 / 窗口按当前模型收敛一次。此时 modelId 通常没变，
  // 不会触发 watch(modelId)，不主动收敛就会把新模型不支持的组合发出去。
  normalizeRunOptions()
  if (typeof route.query.conversation !== 'string' && route.query.new !== '1') {
    const first = currentConversations.value[0]
    if (first) await openConversation(first.id)
  }
  await applyIntent()
}

/**
 * 只重拉模型列表：设置弹窗里新增/删除供应商或模型后（modelCatalogRevision 变了），
 * 输入框的模型下拉要立刻能看到新条目，不能等重进页面。
 */
async function refreshModels(): Promise<void> {
  if (!session.loggedIn || disposed || !spaceReady.value) return
  // 新增自定义模型会连续触发多次目录变更（建供应商 → 启用 → 建模型），
  // 于是并发发起多次拉取。慢的那次更晚回来会把新列表盖掉，下拉看起来
  // 就像没刷新。用组件内的序号只接受最后一次发起的结果。
  const seq = ++modelFetchSeq
  let list: ModelItem[]
  try {
    list = await listModels()
  } catch {
    // 拉取失败就保留旧列表，别把下拉清空。
    return
  }
  if (disposed || seq !== modelFetchSeq) return
  models.value = list
  // 选中的模型可能已被删掉或停用：回落到第一个可用项。
  if (!list.some((item) => item.id === modelId.value)) modelId.value = list[0]?.id ?? null
  normalizeRunOptions()
}

watch(modelCatalogRevision(), () => {
  void refreshModels()
})

async function applyIntent(): Promise<void> {
  if (!spaceReady.value || disposed) return
  const draft = route.query.draft
  const raw = route.query.conversation
  const runId = typeof route.query.run === 'string' ? route.query.run : ''
  const fresh = route.query.new === '1'
  // 任务页签深链接（含定时任务通知）：切到任务页签，task 透传给面板选中。
  const wantTab = route.query.tab === 'schedules' ? 'schedules' : ''
  const taskId = typeof route.query.task === 'string' ? route.query.task : ''
  if (
    typeof draft !== 'string' &&
    typeof raw !== 'string' &&
    !runId &&
    !fresh &&
    !wantTab &&
    !taskId
  )
    return
  if (wantTab) openSchedulesTab(taskId)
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
  delete query.tab
  delete query.task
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
  // 定时任务按模型默认档位跑，但界面上的档位仍要恢复成这条会话自己的记录，别显示上一条会话的选择。
  restoreRunOptions(manual.conversationId)
  errorText.value = ''
  let asked = false
  const outcome = await chatRuns.start({
    conversationId: manual.conversationId,
    workspace: workspace.value,
    prompt: task.prompt,
    content: task.prompt,
    agentId: task.agentId,
    modelId: modelId.value ?? undefined,
    // 界面已恢复这条会话的档位与窗口，就按它发，别让显示与实际执行不一致。
    reasoningEffort: reasoningEffort.value || undefined,
    contextLimit: contextLimit.value || undefined,
    workspaceId: task.workspaceId ?? 0,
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

/** 侧栏新建：带路径＝在已有项目里新开对话，不带＝打开新建项目弹窗。 */
function onCreateFromSidebar(path?: string): void {
  const target = (path || '').trim()
  if (target) {
    void createConversationFromNav(target)
    return
  }
  void openNewProjectDialog()
}

async function createConversationFromNav(workspacePath = ''): Promise<void> {
  const next = workspacePath.trim()
  // 没有指定项目目录：打开新建项目弹窗，选分组 / 填 Git 地址后建项目。
  if (!next) {
    void openNewProjectDialog()
    return
  }
  if (window.api?.loop && next !== workspace.value) {
    try {
      await selectDirectory(next)
    } catch (err) {
      errorText.value = err instanceof Error ? err.message : '切换工作目录失败'
      return
    }
  }
  // 侧栏「在该项目新建对话」可能在主区域停在任务 / 编辑器 / Git 页签时触发，
  // 先切回对话页签，否则新对话建好了却还停在原来的页签上。
  mainTab.value = 'chat'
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
    summonAgentId.value = summonAgentForConversation(id)
    // 恢复这条会话自己的模型：选择记在本机，不同会话互不影响。
    // 本机没记过就用建会话时的模型；都已失效时回落到可用模型。
    const restoredModel = modelForConversation(id, detail.modelId)
    if (restoredModel && restoredModel !== modelId.value) modelId.value = restoredModel
    // 恢复这条会话自己的思考强度与上下文窗口（按恢复后的模型收敛）。
    restoreRunOptions(id)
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

/**
 * 没有目录时按第一条消息自动建一个项目。
 *
 * 目录建在本机的作品根下（根目录本身不出现在界面上），建完登记到当前空间；
 * 本机没装 git 时主进程会跳过建仓，不影响项目使用。
 */
async function ensureProjectWorkspace(title: string): Promise<string> {
  if (!window.api?.loop) throw new Error('只能在桌面端创建项目目录')
  const project = await window.api.loop.createProject(title)
  const path = await window.api.loop.setWorkspace(project.path)
  // 文件夹名是时间戳 + 英文 slug，侧栏还是显示用户那句话，别让人对着一串拼音找项目。
  if (project.displayName) {
    workspaceNames.value = { ...workspaceNames.value, [path]: project.displayName }
  }
  directoryTouched(path, project.path)
  return path
}

/** 进入作用域时恢复上次目录；没有目录时用空串（不再自动兜底默认目录）。 */
async function restoreDirectory(): Promise<string> {
  const id = workspaceId.value
  const saved = id ? spaces.currentDirectory(id) : spaces.ungroupedCurrentDirectory()
  const target = saved || ''
  // 不再自动回落到作品根目录：旧版本把它当成工作目录存下来过，进去只会在根上堆东西。
  if (!target || (projectsRoot.value && target === projectsRoot.value)) return ''
  try {
    const path = await window.api!.loop.setWorkspace(target)
    if (id) spaces.setCurrentDirectory(id, path)
    else spaces.setUngroupedCurrentDirectory(path)
    return path
  } catch {
    // 目录已经不在本机：确认是「父目录还在、目录本身没了」才取消登记，
    // 外接盘没插时父目录也不在，那种情况保留登记，插回来还能用。
    const parent = target.replace(/\/+$/, '').replace(/\/[^/]+$/, '')
    const gone =
      parent && parent !== target
        ? await window.api!.loop.isDirectory(parent).catch(() => false)
        : false
    if (gone) {
      if (id) spaces.removeDirectory(id, target)
      else spaces.removeUngrouped(target)
    }
    return ''
  }
}

/**
 * 当前作用域下的目录列表：分组目录 / 未分组目录。
 * 不再自动塞默认目录——分组只是目录容器，没有目录时由侧栏引导用户新增。
 */
async function ensureDirectories(): Promise<string[]> {
  const id = workspaceId.value
  const raw = id ? spaces.directories(id) : spaces.ungroupedDirectories()
  let visible = raw.filter((dir) => !isLegacyProjectsRoot(dir))
  // 目录可能已经被删掉：启动时核一遍，把确认删掉的失效项取消登记。
  // 只在「父目录还在、目录本身没了」时清理——外接盘没插时父目录也不在，那种情况保留登记。
  if (window.api?.loop && visible.length) {
    const loop = window.api.loop
    const checks = await Promise.all(visible.map((dir) => loop.isDirectory(dir).catch(() => true)))
    const missing = visible.filter((_, index) => !checks[index])
    const pruneable: string[] = []
    for (const dir of missing) {
      const parent = dir.replace(/\/+$/, '').replace(/\/[^/]+$/, '')
      if (!parent || parent === dir) continue
      const parentOk = await loop.isDirectory(parent).catch(() => true)
      if (parentOk) pruneable.push(dir)
    }
    if (pruneable.length) {
      visible = visible.filter((dir) => !pruneable.includes(dir))
      for (const dir of pruneable) {
        if (id) spaces.removeDirectory(id, dir)
        else spaces.removeUngrouped(dir)
      }
    }
  }
  if (id) {
    // 老数据里的作品根目录 / 失效目录：写回一次，以后不会再出现。
    if (visible.length !== raw.length) spaces.setDirectories(id, visible)
    // 单目录时代的旧键在读取时已并入列表，这里写回一次把旧键清掉。
    else if (raw.length) spaces.setDirectories(id, visible)
  } else if (visible.length !== raw.length) {
    // 未分组已经在上面逐条移除，这里不再重复写。
  }
  return visible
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
  // 空路径表示「新项目」：打开新建项目弹窗，不再只清空目录等第一条消息。
  if (!key) {
    void openNewProjectDialog()
    return
  }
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
/** 侧栏目录下的「待办」：切到该目录并打开任务页签。 */
async function onOpenDirectoryTodos(path: string): Promise<void> {
  await selectDirectory(path)
  if (directoryKey(workspace.value) !== directoryKey(path)) return
  openSchedulesTab()
}

/** 侧栏目录下的「正在进行的会话」：切到该目录并打开这条对话。 */
async function onOpenDirectoryRun(path: string, conversationId: number): Promise<void> {
  await selectDirectory(path)
  if (directoryKey(workspace.value) !== directoryKey(path)) return
  await openConversation(conversationId)
  // 人是从任务/编辑器页签点进来的也要看到对话：打开会话一律回「对话」页签。
  if (activeId.value === conversationId) mainTab.value = 'chat'
}

/** 侧栏目录下的「打开的终端」：切到该目录，在详情面板里挂上这个 pty 会话。 */
async function onOpenDirectoryTerminal(path: string, sessionId: string): Promise<void> {
  await selectDirectory(path)
  if (directoryKey(workspace.value) !== directoryKey(path)) return
  await openTerminalInPanel(sessionId)
}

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

/** 选择分组：弹窗里点一行即选定；null=未分组，undefined=取消。 */
interface GroupPickRequest {
  title: string
  current: number | null
  /** 不列出的分组（例如目录当前所在分组，移动它没有意义） */
  exclude?: number | null
  /** 是否提供「未分组」这一目标 */
  allowUngrouped?: boolean
}
const groupPickOpen = ref(false)
const groupPickPath = ref('')
const groupPickTitle = ref('添加到分组')
const groupPickCurrent = ref<number | null>(null)
const groupPickExclude = ref<number | null>(null)
const groupPickAllowUngrouped = ref(true)
let groupPickResolve: ((value: number | null | undefined) => void) | null = null
const groupPickGroups = computed(() =>
  spaces.items
    .filter((item) => item.id !== groupPickExclude.value)
    .map((item) => ({
      id: item.id,
      name: item.name || `分组 #${item.id}`,
      count: spaces.directories(item.id).length
    }))
)

function promptPickGroup(
  path: string,
  request: GroupPickRequest
): Promise<number | null | undefined> {
  if (!spaces.items.some((item) => item.id !== request.exclude)) {
    // 没有任何可选分组：别再弹一个空窗。
    return Promise.resolve(request.allowUngrouped ? null : undefined)
  }
  groupPickPath.value = path
  groupPickTitle.value = request.title
  groupPickCurrent.value = request.current
  groupPickExclude.value = request.exclude ?? null
  groupPickAllowUngrouped.value = request.allowUngrouped !== false
  groupPickOpen.value = true
  return new Promise((resolve) => {
    groupPickResolve = resolve
  })
}

function onGroupPick(groupId: number | null): void {
  groupPickResolve?.(groupId)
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
  const targetGroupId = await promptPickGroup(path, {
    title: '添加到分组',
    current: activeGroupId.value ?? null
  })
  if (targetGroupId === undefined) return
  if (targetGroupId === null) {
    spaces.addUngrouped(path)
  } else {
    spaces.moveDirectory(path, groupIdOfDirectory(path), targetGroupId)
  }
  await refreshWorkspaces()
  // 目录刚登记进本地缓存，侧栏用的是 store 的目录列表，这里显式重算一次，
  // 避免只更新了名称却没把新目录画出来。
  const scopeId = workspaceId.value
  directories.value = scopeId ? spaces.directories(scopeId) : spaces.ungroupedDirectories()
  await selectDirectory(path)
  startNew()
}

/**
 * 从所在分组/未分组移除目录；只是取消登记，不会删除本机文件。
 * groupId 由侧栏行传入：分组行是分组 id，未分组行是 null。不能拿「当前作用域」
 * 代替——侧栏会把所有分组都列出来，当前在未分组时点分组里的项目，用当前作用域
 * 会删错列表（表现就是点了没反应）。
 */
async function onDropDirectory(path: string, groupId?: number | null): Promise<void> {
  const key = directoryKey(path)
  const activeId = workspaceId.value ?? null
  const id = groupId === undefined ? activeId : groupId
  // 宿主进程也记着这份历史目录，不一起忘掉的话下次启动会被「旧项目导入」复活。
  await window.api?.loop.forgetWorkspace(path).catch(() => [])
  if (id) {
    const next = spaces.removeDirectory(id, path)
    // 只有移除的是当前作用域里的目录，才动当前列表；否则会把别的分组的列表显示出来。
    if (id === activeId) directories.value = next
    // 目录归属以服务端为准，本地删完要把新列表推上去，否则刷新就被服务端覆盖回来。
    void setWorkspaceDirectories(id, session.clientId, next).catch(() => [])
  } else {
    spaces.removeUngrouped(path)
    if (!activeId) directories.value = spaces.ungroupedDirectories()
  }
  if (directoryKey(workspace.value) === key) {
    const next = id ? spaces.currentDirectory(id) : spaces.ungroupedCurrentDirectory()
    if (next) await selectDirectory(next)
    startNew()
  }
}

function startNew(): void {
  activeId.value = null
  // 新对话的主智能体固定跟服务端默认；这里能选的只是「自动召唤谁」。
  agentId.value = ''
  summonAgentId.value = ''
  errorText.value = ''
  focusComposer()
}

/** 把光标交给输入框，新建对话后不用再点一下才能打字。 */
function focusComposer(): void {
  void nextTick(() => {
    composerRef.value?.focus()
    // 切作用域时路由会让页面重挂，第一帧可能还没有输入框，补一次。
    window.setTimeout(() => composerRef.value?.focus(), 220)
  })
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
    errorText.value = '这个会话还没有项目目录'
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
      window.api?.detailWindow?.notifyConversationsChanged()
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
    window.api?.detailWindow?.notifyConversationsChanged()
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
  // 监听器会写缓存；这里不用额外处理。
}

/** 打开新建项目弹窗；拖入文件夹时直接把它预填成「已有文件夹」。 */
async function openNewProjectDialog(seed = ''): Promise<void> {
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
  newProjectSeed.value = preset
  newProjectOpen.value = true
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
  workspaceDialogName.value = workspaceNames.value[target] || ''
  workspaceDialogOpen.value = true
}

/**
 * 新建项目弹窗确认：把目录登记到所选分组（或未分组），切过去并打开它的对话。
 *
 * 新建/克隆出来的目录已经在本机落盘；选已有文件夹时只需登记。目录归属以
 * 服务端为准，登记后由 store 排队同步，和侧栏添加目录走同一条链路。
 * 新目录没有历史会话，切过去自然是空白对话；已有文件夹则回到它最近的会话。
 */
async function onNewProjectCreated(result: NewProjectResult): Promise<void> {
  const path = result.path.trim()
  if (!path) return
  const groupId = result.groupId ?? null
  const currentGroup = activeGroupId.value

  // 记显示名：克隆/新建时用用户起的项目名，侧栏显示人话。
  if (result.name) {
    workspaceNames.value = { ...workspaceNames.value, [path]: result.name }
    void window.api?.loop?.setWorkspaceName(path, result.name).catch(() => [])
  }

  // 登记归属：已有文件夹若挂在别处，先移走；新目录直接加进目标位置。
  if (groupId) {
    const from = groupIdOfDirectory(path)
    if (from !== groupId) spaces.moveDirectory(path, from, groupId)
    else spaces.addDirectory(groupId, path)
    spaces.setCurrentDirectory(groupId, path)
    void spaces.rememberGit(groupId, [path])
  } else {
    const from = groupIdOfDirectory(path)
    if (from !== null) spaces.moveDirectory(path, from, null)
    else if (!spaces.ungroupedDirectories().includes(path)) spaces.addUngrouped(path)
    spaces.setUngroupedCurrentDirectory(path)
  }
  await refreshWorkspaces()

  // 目标分组和当前不同：改路由让页面按新作用域重挂载，重挂载时按刚记的当前目录进入。
  if (groupId !== currentGroup) {
    const query: Record<string, string> = { ...(route.query as Record<string, string>) }
    delete query.workspaceId
    delete query.ungrouped
    if (groupId) query.workspaceId = String(groupId)
    else query.ungrouped = '1'
    // 新建的项目开空白对话；否则重挂载会去开该分组里最近的一条旧对话。
    if (!result.existing) query.new = '1'
    await router.replace({ name: 'chat', query })
    return
  }

  const scopeId = workspaceId.value
  directories.value = scopeId ? spaces.directories(scopeId) : spaces.ungroupedDirectories()
  // 和点侧栏目录一致：新项目没有会话就开空白对话，已有文件夹则打开它最近的会话。
  await onSelectDirectory(path)
}

/** 目录弹窗确认：已登记的目录只刷新名称，新目录再询问分组后加入并切过去。 */
async function onWorkspaceCreated(entry: { path: string }): Promise<void> {
  await refreshWorkspaces()
  const alreadyGrouped = groupIdOfDirectory(entry.path) !== null
  const alreadyUngrouped = spaces.ungroupedDirectories().includes(entry.path)
  if (alreadyGrouped || alreadyUngrouped) {
    const scopeId = workspaceId.value
    directories.value = scopeId ? spaces.directories(scopeId) : spaces.ungroupedDirectories()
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

/** 分组编辑（改名/改目录）保存后刷新侧栏。 */
async function onGroupUpdated(): Promise<void> {
  await refreshWorkspaces()
}

/** 分组创建成功：切到该分组。 */
async function onGroupCreated(group: Workspace): Promise<void> {
  await spaces.load()
  await router.replace({ name: 'chat', query: { workspaceId: String(group.id) } })
}

/** 目录「移动到分组…」：选目标分组在弹窗里完成。 */
async function onMovePrompt(path: string, fromGroupId: number | null): Promise<void> {
  const picked = await promptPickGroup(path, {
    title: '移动到分组',
    current: fromGroupId,
    exclude: fromGroupId,
    allowUngrouped: true
  })
  if (picked === undefined || picked === fromGroupId) return
  await onMoveDirectory(path, picked, fromGroupId)
}

/** 分组重命名：复用分组编辑弹窗。 */
function openGroupRename(groupId: number): void {
  const target = spaces.items.find((item) => item.id === groupId)
  if (!target) return
  editingGroup.value = target
  groupDialogOpen.value = true
}

/**
 * 删除分组：服务端没有硬删除，归档即可让分组从侧栏消失，目录与会话都还在。
 * 先把目录转进未分组，避免这些项目跟着分组一起消失；本机文件夹不动。
 */
function onDeleteGroup(groupId: number): void {
  const target = spaces.items.find((item) => item.id === groupId)
  if (!target) return
  const paths = spaces.directories(groupId)
  const name = target.name || `分组 #${groupId}`
  dialog.warning({
    title: '删除分组',
    content: paths.length
      ? `「${name}」里的 ${paths.length} 个项目会转到未分组；本机文件夹和会话都不受影响。`
      : `「${name}」是空分组，删除后不再出现在侧栏。`,
    positiveText: '删除分组',
    negativeText: '取消',
    danger: true,
    onPositiveClick: () => deleteGroupConfirmed(groupId)
  })
}

/** 删除确认后的实际动作：目录先转未分组，再归档分组。 */
async function deleteGroupConfirmed(groupId: number): Promise<void> {
  const target = spaces.items.find((item) => item.id === groupId)
  if (!target) return
  const paths = spaces.directories(groupId)
  for (const path of paths) {
    if (!spaces.ungroupedDirectories().includes(path)) spaces.addUngrouped(path)
  }
  spaces.setDirectories(groupId, [])
  try {
    await spaces.archive(groupId)
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '删除分组失败'
    return
  }
  if (activeGroupId.value === groupId) {
    // 当前作用域被删：退回未分组，并优先进入刚转过来的目录。
    await router.replace({ name: 'chat', query: {} })
    const next = paths[0] || spaces.ungroupedDirectories()[0] || ''
    if (next) await selectDirectory(next)
    else startNew()
  }
  await refreshWorkspaces()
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

/**
 * 运行中插话：把消息注入当前这一轮，不打断已产出的内容。
 * 注入失败（本轮刚好结束等）就回落成普通排队，用户不会丢消息。
 */
async function steerMessage(
  conversationId: number,
  text: string,
  content: string,
  attachments: ChatAttachmentInput[] = []
): Promise<void> {
  try {
    if (attachments.length) throw new Error('插话暂不支持附件')
    await steerRun(conversationId, content)
    // 带上完整字段：没赶上步边界时运行中心会把它原样放回队列，而不是凭空消失。
    chatRuns.pushSteer(conversationId, {
      text,
      content,
      title: text.slice(0, 24),
      workspace: workspace.value,
      agentId: effectiveAgentId(),
      modelId: modelId.value ?? undefined,
      reasoningEffort: reasoningEffort.value || undefined,
      contextLimit: contextLimit.value || undefined
    })
    stickToBottom(true)
  } catch (err) {
    // 本轮刚好结束、服务端拒绝：回落成排队，用户不必重发。
    lastSendText.value[conversationId] = text
    chatRuns.enqueue(conversationId, {
      content,
      title: text.slice(0, 24),
      workspace: workspace.value,
      agentId: effectiveAgentId(),
      modelId: modelId.value ?? undefined,
      reasoningEffort: reasoningEffort.value || undefined,
      contextLimit: contextLimit.value || undefined,
      attachments
    })
    message.warning(err instanceof Error ? err.message : '插话失败，已改为排队')
    stickToBottom(true)
  }
}

async function send(
  text: string,
  attachments: ChatAttachmentInput[] = [],
  steer = false
): Promise<void> {
  // 正在建会话：还没有会话 id，没地方排队，先把内容放回输入框。
  if (creating.value) {
    restoreComposer(text)
    return
  }
  // 只发送输入框里仍然保留的引用；用户删掉 `path:行号` 后对应代码块不再混进消息。
  const contexts = composerContexts.value.filter((block) => text.includes(contextHeader(block)))
  if (!text && contexts.length === 0) return
  if (!spaceReady.value) {
    errorText.value = '空间还没准备好，稍等再发一次'
    restoreComposer(text)
    return
  }
  errorText.value = ''
  if (!modelId.value) {
    errorText.value = '先选择一个模型'
    restoreComposer(text)
    return
  }
  // 引用头就地展开成代码块：消息里每条引用只出现一次，不会和草稿里的胶囊重复
  const inline = inlineContexts(text, contexts)
  // @ 召唤：把「@名称」展开成机器可读的 <agent-mention>，气泡仍显示原话。
  // 选了「自动召唤」的智能体时，每条消息都补一条标记，效果和用户手打 @ 一样。
  let content = expandMentions(inline, agents.value).content
  const autoSummon = summonAgentId.value
    ? agents.value.find((agent) => agent.agentId === summonAgentId.value)
    : undefined
  if (
    autoSummon?.agentId &&
    !parseMentions(content).some((m) => m.agentId === autoSummon.agentId)
  ) {
    content = `${content}\n\n${mentionMarkup(autoSummon)}`
  }
  const title = text ? text.slice(0, 24) : `查看 ${contexts[0]?.name || '代码'}`
  const generation = bootGeneration
  const selectedSpace = scopeId.value

  // 当前会话还在生成，或队里已有积压：排到队尾，按顺序发，不打断正在跑的那一轮。
  if (activeId.value) {
    const conversationId = activeId.value
    const running = runStore.statusOf(conversationId) === 'running'
    const queued = chatRuns.queueOf(conversationId).length > 0
    // 运行中显式插话：直接注入这一轮；队列有积压时也以插话优先（用户就是要马上生效）。
    if (steer && running) {
      composerContexts.value = []
      await steerMessage(conversationId, text, content, attachments)
      return
    }
    if (running || queued) {
      lastSendText.value[conversationId] = text
      chatRuns.enqueue(conversationId, {
        content,
        title,
        workspace: workspace.value,
        agentId: effectiveAgentId(),
        modelId: modelId.value ?? undefined,
        reasoningEffort: reasoningEffort.value || undefined,
        contextLimit: contextLimit.value || undefined,
        attachments
      })
      composerContexts.value = []
      // 队列有积压但当前没在跑（上一轮失败/停止留下的）：先把队首发出去。
      if (!running) chatRuns.drainQueue(conversationId)
      stickToBottom(true)
      return
    }
  }

  // 消息上屏前发送键先转圈：建会话/建连都可能要一会儿，别让人以为没点上。
  beginPosting()
  // 建会话这一段才算「发送中」：拿到 id 后运行状态由 runStore 接管，
  // 这样第一个会话还在跑时，在同一个目录里新建的会话照样能发出去。
  creating.value = true
  try {
    if (!activeId.value) {
      // 还没有项目目录就顺手建一个：用户不用先理解「选工作目录」。
      const target = workspace.value || (await ensureProjectWorkspace(title))
      if (disposed || generation !== bootGeneration) return
      const created = await createConversation({
        modelId: modelId.value,
        clientId: session.clientId,
        title,
        workspace: target,
        workspaceId: selectedSpace
      })
      if (disposed || generation !== bootGeneration) return
      conversations.value = [created, ...conversations.value]
      window.api?.detailWindow?.notifyConversationsChanged()
      activeId.value = created.id
      // 新会话落库后把实际生效的智能体记到这条会话名下。
      rememberConversationAgent(created.id, effectiveAgentId())
      if (summonAgentId.value) rememberSummonAgent(created.id, summonAgentId.value)
    }
  } catch (err) {
    if (disposed || generation !== bootGeneration) return
    endPosting()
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
      reasoningEffort: reasoningEffort.value || undefined,
      contextLimit: contextLimit.value || undefined,
      workspaceId: selectedSpace,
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
    endPosting()
    reportSendError(err instanceof Error ? err.message : '发送失败', text)
  } finally {
    // 跑完还没有用户气泡（失败/被停止）：loading 收掉，别一直转。
    endPosting()
    if (!disposed && generation === bootGeneration) stickToBottom(true)
  }
}

/**
 * 停止当前会话的运行；后台别的会话不受影响。重复点击由运行中心忽略。
 */
function stop(): void {
  if (!activeId.value) return
  chatRuns.stop(activeId.value)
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
    reasoningEffort: reasoningEffort.value || undefined,
    contextLimit: contextLimit.value || undefined,
    workspaceId: scopeId.value,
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
      const message = err instanceof Error ? err.message : '提交失败'
      // 服务端已经没有这条待答提问（运行已重启 / 已超时 / 已答过）：卡片再留成可编辑也提交不上。
      if (message.includes('提问不存在')) {
        current.question.status = 'done'
        current.question.error = '这次提问已结束，直接在输入框里回复即可'
      } else {
        current.question.status = 'pending'
        current.question.error = message
      }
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
  <div class="flex h-full min-h-0 text-[var(--ec-fg)]">
    <SidebarColumn v-if="isChat" active="chat">
      <DirectorySidebar
        v-if="isChat"
        :groups="sidebarGroups"
        :ungrouped="ungroupedDirs"
        :workspace="workspace"
        :active-group-id="activeGroupId"
        :workspace-names="displayNames"
        :activity="directoryActivity"
        :loading="!spaceReady && !spaces.bootedOnce"
        @create="onCreateFromSidebar"
        @select="onSelectDirectory"
        @open="onOpenDirectory"
        @edit="openWorkspaceEdit"
        @add-directory="openNewProjectDialog()"
        @add-folder="openNewProjectDialog"
        @drop-directory="onDropDirectory"
        @add-group="openGroupCreate"
        @move-directory="onMoveDirectory"
        @move-prompt="onMovePrompt"
        @rename-group="openGroupRename"
        @delete-group="onDeleteGroup"
        @open-todos="onOpenDirectoryTodos"
        @open-run="onOpenDirectoryRun"
        @open-terminal="onOpenDirectoryTerminal"
      />
    </SidebarColumn>
    <section class="ec-stage flex min-w-0 flex-1 flex-col">
      <!-- 标题栏即主区域页签栏：对话 / 任务 / 编辑器 / Git，末尾是新增按钮；空白处可拖动窗口 -->
      <header
        class="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--ec-border)] px-4"
        :class="mac && 'window-drag'"
      >
        <MainTabBar
          v-model="mainTab"
          :tabs="mainTabs"
          :disabled="!workspace"
          @add-editor="openEditorTab"
          @add-git="openGitTab"
        />
        <!-- 详情面板开关：面板默认收起，展开后右侧才让出宽度 -->
        <button
          type="button"
          class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors"
          :class="
            detailPanelStore.open
              ? 'bg-[var(--ec-canvas-inset)] text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]'
          "
          :title="detailPanelStore.open ? '收起详情面板' : '展开详情面板'"
          :aria-label="detailPanelStore.open ? '收起详情面板' : '展开详情面板'"
          :aria-pressed="detailPanelStore.open"
          @click="detailPanelStore.toggleOpen()"
        >
          <PanelRightIcon width="15" height="15" />
        </button>
      </header>
      <div v-show="mainTab === 'chat'" class="flex min-h-0 flex-1 flex-col">
        <div class="relative flex min-h-0 flex-1 flex-col">
          <div
            ref="scroller"
            class="min-h-0 flex-1 overflow-auto [overflow-anchor:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
          <!-- 原生滚动条隐藏，改成移入才浮现的悬浮条，不占正文宽度 -->
          <OverlayScrollbar :target="scroller" />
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
        <!-- 区块: 排队中的消息 · .queued-panel -->
        <div v-if="queuedMessages.length" class="queued-panel px-4 pt-2">
          <div class="queued-panel__list mx-auto flex max-w-3xl flex-col gap-1">
            <div
              v-for="item in queuedMessages"
              :key="item.id"
              class="queued-panel__row flex items-center gap-2 rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-canvas-inset)] px-2.5 py-1.5 text-xs"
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
                class="queued-panel__send shrink-0 rounded px-1.5 py-0.5 text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-accent)]"
                title="立即发送：注入当前这一轮，不打断已产出的内容（带附件的消息不能插话）"
                @click="steerQueued(item)"
              >
                立即发送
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
          v-model:reasoning-effort="reasoningEffort"
          v-model:context-limit="contextLimit"
          :agent-id="agentId"
          :agents="agents"
          :models="models"
          :effort-labels="effortLabels"
          :context-windows="contextWindows"
          :sending="sending"
          :posting="posting"
          :stopping="stopping"
          :skills="agentSkills"
          :agents-loading="agentsLoading"
          :agents-error="agentsError"
          :summon-agent-id="summonAgentId"
          :workspace="workspace"
          :directories="composerDirectories"
          :workspace-names="displayNames"
          :seed="composerSeed"
          :seed-key="composerSeedKey"
          @send="send"
          @draft-change="onDraftChange"
          @update:summon-agent-id="onSummonSelect"
          @stop="stop"
          @open-ref="openEditorAt"
          @quick-action="onQuickAction"
          @refresh-skills="onRefreshSkills"
          @reload-agents="reloadAgents"
          @change-workspace="onSelectDirectory"
          @create-workspace="openNewProjectDialog()"
          @configure-model="ui.openSettings('models')"
        />
      </div>
      <!-- 任务页签：和编辑器 / Git 一样铺满主区域；只在该页签激活时挂载，切走停掉轮询 -->
      <div v-if="mainTab === 'schedules'" class="flex min-h-0 flex-1 flex-col">
        <SchedulePanel :initial-task-id="scheduleTaskId" @open-chat="onScheduleOpenChat" />
      </div>
      <!-- 编辑器页签：主区域整块让给工作区编辑器；右侧详情面板有自己的一套页签，互不影响 -->
      <div v-show="mainTab === 'editor'" class="flex min-h-0 flex-1 flex-col">
        <WorkspaceTabView
          v-if="mainTabs.some((tab) => tab.id === 'editor')"
          ref="editorRef"
          :dir="workspace"
          :show-tree="true"
          tree-side="left"
          @add-context="onDevAddContext"
        />
      </div>
      <!-- Git 页签：整块给源码管理；只在该页签激活时挂载，切走就停掉状态轮询 -->
      <div
        v-if="mainTab === 'git' && mainTabs.some((tab) => tab.id === 'git')"
        class="flex min-h-0 flex-1 flex-col"
      >
        <GitPanel :dir="workspace" @open-file="onOpenFileInEditor" />
      </div>
    </section>
    <DetailPanel
      v-if="!detailPoppedOut"
      ref="detailPanelRef"
      :dir="workspace"
      :dir-label="devDirLabel"
      :suspended="detailSuspended"
      mode="docked"
      :workspace-id="scopeId"
      :conversations="currentConversations"
      :conversation-id="activeId"
      :runs="runStore.runs"
      @popout="popOutDetail"
      @select-conversation="selectConversation"
      @rename-conversation="openRename"
      @remove-conversation="removeConversation"
      @acknowledge-run="runStore.acknowledge"
    />
    <NewProjectDialog
      v-model:show="newProjectOpen"
      :groups="newProjectGroups"
      :default-group-id="activeGroupId"
      :initial-path="newProjectSeed"
      @created="onNewProjectCreated"
    />
    <WorkspaceDialog
      v-model:show="workspaceDialogOpen"
      :initial-path="workspaceDialogSeed"
      :initial-name="workspaceDialogName"
      mode="edit"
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
      @updated="onGroupUpdated"
    />
    <GroupPickDialog
      :show="groupPickOpen"
      :title="groupPickTitle"
      :path="groupPickPath"
      :groups="groupPickGroups"
      :current="groupPickCurrent"
      :allow-ungrouped="groupPickAllowUngrouped"
      @update:show="cancelGroupPick"
      @pick="onGroupPick"
    />
  </div>
</template>

<style scoped>
/* 区块锚点：排队中的消息。删掉上面那段模板时，这条规则一起删。 */
.queued-panel {
}
</style>
