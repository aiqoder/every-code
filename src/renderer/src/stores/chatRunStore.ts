import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref } from 'vue'
import type { ChatHub, ChatHubSnapshot } from 'chengzi-agent-sdk/browser'
import type { ChatAttachmentInput, ChatEvent, ChatToolResult } from '@/api/chat'
import { getConversation } from '@/api/conversations'
import { clientSocketOpened, retainClientSocket } from '@/lib/clientSocket'
import { sdkClient } from '@/lib/sdk'
import { nextId, type TimelineItem, type ToolTimelineItem } from '@/views/chat/types'
import { lacksLastReply, mergeTimeline } from '@/views/chat/keepReply'
import { messagesToTimeline } from '@/views/chat/applyEvent'
import { useRunStore } from './runStore'
import { useSessionStore } from './sessionStore'

/** 一次聊天运行的结果。页面用它更新标题、提示错误、结算定时任务。 */
export interface ChatRunOutcome {
  conversationId: number
  ok: boolean
  stopped: boolean
  error: string
  /** 服务端最后落库的会话标题，用来自动改名 */
  title: string
  /** 最后一段助手正文，定时任务结算要用 */
  summary: string
}

export interface ChatRunInput {
  conversationId: number
  /** 运行所在目录：跑完用它记「这个目录最近跑完的会话」 */
  workspace: string
  /** 追加到时间轴的用户气泡；提交答案时留空 */
  prompt?: string
  content: string
  /** 用户选用的智能体；留空表示跟随服务端默认智能体 */
  agentId?: string
  /** 本轮使用的模型；客户端按会话记在本机，随请求带上去 */
  modelId?: number
  /** 本轮思考强度（模型 reasoningOptions 中的一项）；空 = 模型默认 */
  reasoningEffort?: string
  /** 本轮上下文窗口（token）；0 = 模型上限 */
  contextLimit?: number
  /** 随本轮一起发的图片 / 文件 */
  attachments?: ChatAttachmentInput[]
  toolResults?: ChatToolResult[]
  /** 定时任务手动运行会带着页面给的句柄进来 */
  controller?: AbortController
  onEvent?: (event: ChatEvent) => void
  /** 会话所属空间/分组。 */
  workspaceId?: number
}

const EMPTY: TimelineItem[] = []

/** 排队中的一条待发送消息。 */
export interface QueuedChat {
  id: number
  /** 发送用的完整内容（已展开代码引用） */
  content: string
  /** 会话标题候选 */
  title: string
  /** 入队时所在目录 */
  workspace: string
  /** 入队时选用的智能体；留空表示跟随服务端默认智能体 */
  agentId?: string
  /** 入队时选中的模型 */
  modelId?: number
  /** 入队时的思考强度；空 = 模型默认 */
  reasoningEffort?: string
  /** 入队时的上下文窗口；0 = 模型上限 */
  contextLimit?: number
  /** 入队时带的附件 */
  attachments?: ChatAttachmentInput[]
}

const EMPTY_QUEUE: QueuedChat[] = []
const EMPTY_STEERS: SteerOverlay[] = []

/** 一条已投递的插话。服务端在步边界注入，注入后历史里才会出现这条用户消息。 */
export interface SteerOverlay {
  id: number
  /** 气泡里显示的原文 */
  text: string
  /** 投递用的完整内容；没赶上本轮时原样放回队列 */
  content: string
  /** 会话标题候选，放回队列时沿用 */
  title: string
  /** 入队时所在目录 */
  workspace: string
  agentId?: string
  modelId?: number
  reasoningEffort?: string
  contextLimit?: number
  attachments?: ChatAttachmentInput[]
  /**
   * 投递那一刻时间轴里最后一条用户消息的原文。
   * 落库后的插话一定排在它后面，靠它把「这条插话」和更早的同文消息区分开。
   */
  afterText: string
  /** 服务端已确认在步边界注入本轮（收到 run_steer 事件） */
  injected: boolean
}

/** 投递插话时要带上原队列条目的全部字段：没赶上本轮时可以原样放回队列。 */
export type SteerInput = Omit<SteerOverlay, 'id' | 'afterText' | 'injected'>

/**
 * 聊天运行中心：运行不再挂在 ChatView 或单次请求上。
 *
 * 订阅由 SDK 的 ChatHub 托管：它内部始终只订阅一条会话（当前页面上这条），
 * 切会话时旧的连接自己断、新的接上，切回时用游标补齐切走期间的过程事件。
 * 这里只把快照映射成页面用的时间轴、队列和运行状态。
 *
 * - 切会话/切空间后运行继续，回来还能看到实时过程；
 * - 会话列表用 runStore 的状态显示绿色 loading / 绿点；
 * - 跑完按目录记一条，后台胶囊据此跳回对话；
 * - 手机等其他终端发起/停止的运行实时同步到本机。
 */
export const useChatRunStore = defineStore('chatRuns', () => {
  const session = useSessionStore()
  const runStore = useRunStore()

  /** 按会话缓存的时间轴。正在运行的会话由这里驱动，页面只负责渲染。 */
  const timelines = ref<Record<number, TimelineItem[]>>({})
  /** 按会话的待发送队列：一轮没跑完时后续消息先排着，跑完自动接着发。 */
  const queues = ref<Record<number, QueuedChat[]>>({})
  /** 运行中已投递给服务端的插话；injected 表示已在步边界生效。 */
  const steers = ref<Record<number, SteerOverlay[]>>({})
  /**
   * 已经落库的插话消息 id（`m-<数字>`）。
   *
   * SDK 刷回来的历史不带 `steer` 标记（只有走 REST 灌进来的才有），靠这份 id 把
   * 「这条是插话」的标签补回去，否则一轮结束后气泡上的标记会莫名其妙消失。
   */
  const landedSteerIds = ref<Record<number, string[]>>({})
  let steerSeq = 0
  /**
   * 已经点了停止、但服务端还没回 idle 的会话。
   * SDK ChatSession 负责发停止请求并带 15 秒兜底；这里只镜像它的 stopping 状态。
   */
  const stoppingIds = ref<number[]>([])
  let queueSeq = 0
  /** 本机发起的运行：用于「停止」和防止同一会话重复发起。 */
  const controllers = new Map<number, AbortController>()
  /** 本机运行期间占一份 socket 连接，页面卸载后工具帧仍能回写。 */
  const releases = new Map<number, () => void>()
  /**
   * SDK 的单活跃订阅中枢：内部同时只订阅一条会话。
   * 换账号（sdkClient 换实例）后重建，见 `hubOf()`。
   */
  let hub: ChatHub | null = null
  let hubClient: ReturnType<typeof sdkClient> | null = null
  let hubUnsubscribe: (() => void) | null = null
  /**
   * 每条会话的快照缓存。SDK 只保证当前那条在订阅，其他会话的快照是切走时留下的，
   * 这里留着用于渲染时间轴、判断能不能回收。
   */
  const snapshots = new Map<number, ChatHubSnapshot>()
  /** 当前正在页面上看的会话；SDK 的订阅跟着它走。 */
  let watched: number | null = null
  /** 本机正在发起/等待的会话，避免把它自己的运行误判成远端运行。 */
  const localRuns = new Set<number>()
  /** 已按远端运行登记到 runStore 的会话。 */
  const remoteRuns = new Set<number>()
  /** 远端运行期间额外保活的 socket。 */
  const remoteReleases = new Map<number, () => void>()
  /** 被用户停掉的那一轮留下的说明，等下一条消息发出去时附给模型。 */
  const stoppedPrompts = new Map<number, string>()
  /**
   * 刚跑完/刚停下不久的时间点。
   *
   * 服务端把这一轮写库比 SSE 慢，紧接着刷回来的历史可能是「旧一版」：缺本轮的用户
   * 消息或最后一条正文。这个窗口内宁可留着屏幕上的时间轴，也不要被旧历史抹掉。
   */
  const settledAt = new Map<number, number>()
  const SETTLE_GUARD_MS = 20_000

  /**
   * 本机这一轮结束的兜底信号。
   *
   * SDK 靠 SSE 的 run_finished 结算 run()，一旦这一帧丢了（断流重连时从 cursor 恢复也可能
   * 漏首帧），run() 的 Promise 就永远不 resolve，页面会一直停在「正在生成」、停止按钮一直
   * 转。SDK 自己已经把 status 改回 idle 了，这里见到「idle + 本轮已有正文」就替它收尾。
   */
  const idleHooks = new Map<number, () => void>()
  const localStartedAt = new Map<number, number>()
  const seenRunning = new Set<number>()

  function settleGuard(id: number): boolean {
    const at = settledAt.get(id)
    // 本机这一轮还没在 finally 里收尾时，同样算「刚结束」：服务端刷历史可能比 run()
    // 返回还早，这段空档里也不能让旧历史把刚出现的回复抹掉。
    return localRuns.has(id) || (Boolean(at) && Date.now() - (at ?? 0) < SETTLE_GUARD_MS)
  }

  function itemsOf(id: number): TimelineItem[] {
    return timelines.value[id] ?? EMPTY
  }

  function setTimeline(id: number, items: TimelineItem[]): void {
    timelines.value = { ...timelines.value, [id]: items }
  }

  function setItems(id: number, items: TimelineItem[]): void {
    hubOf().session(id)?.setItems(items)
    setTimeline(id, items)
  }

  function pushNote(id: number, text: string): void {
    setItems(id, [...itemsOf(id), { kind: 'note', id: nextId('note'), text, tone: 'info' }])
  }

  /** 服务端停止时会自己塞一条「已停止」，本地已有更详细的结算，去掉重复的那条。 */
  function dropStoppedNote(id: number): void {
    const items = itemsOf(id)
    const kept = items.filter((item) => !(item.kind === 'note' && item.text.trim() === '已停止'))
    if (kept.length !== items.length) setItems(id, kept)
  }

  /** 这一轮（最后一条用户消息之后）被停止前到底动过什么：写了几次文件、跑了几条命令。 */
  function turnItems(id: number): TimelineItem[] {
    const all = itemsOf(id)
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].kind === 'user') return all.slice(i + 1)
    }
    return all
  }

  function stopStats(id: number): { writes: number; commands: number } {
    const tools = turnItems(id).filter((item): item is ToolTimelineItem => item.kind === 'tool')
    return {
      writes: tools.filter((item) => /write|edit|patch|create/i.test(item.name)).length,
      commands: tools.filter((item) => /bash|shell|exec|run|command|terminal/i.test(item.name))
        .length
    }
  }

  /** 这一轮模型有没有留下正文：有就说明它已经自己收过尾，不用再补上下文。 */
  function turnHasText(id: number): boolean {
    return turnItems(id).some((item) => item.kind === 'assistant' && item.text.trim().length > 0)
  }

  /** 同上，但直接对一份时间轴判断（快照落盘前用）。 */
  function itemsHaveReply(items: TimelineItem[]): boolean {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.kind === 'user') return false
      if (item.kind === 'assistant' && item.text.trim()) return true
    }
    return false
  }

  /** 本轮最后一段助手正文：SDK 丢结束帧时用它作为这一轮的 summary。 */
  function lastReplyText(id: number): string {
    const items = itemsOf(id)
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.kind === 'user') return ''
      if (item.kind === 'assistant' && item.text.trim()) return item.text
    }
    return ''
  }

  /**
   * 用户点停止后的落地说明。
   *
   * 服务端停止会把这一轮整轮丢掉（含已经流出来的正文），界面上能留下的只有本地
   * 这份时间轴，所以要趁它还在把「做过什么」结算清楚：改了几个文件、跑了几条命令，
   * 并说清没做完的不会自己继续。比光丢一句「已停止」有用得多。
   */
  function stopRecap(id: number): string {
    const { writes, commands } = stopStats(id)
    const acted: string[] = []
    if (writes) acted.push(`写入了 ${writes} 次文件`)
    if (commands) acted.push(`执行了 ${commands} 条命令`)
    if (!acted.length) {
      return '已停止 · 这一轮还没落到文件或命令上，不需要清理什么。想接着说就行。'
    }
    return `已停止 · 这一轮${acted.join('、')}，改动都留在磁盘上。没做完的部分不会自己继续，要接着做直接说一声。`
  }

  /**
   * 给模型看的停止说明：附在下一条消息的最前面发出去。
   *
   * 停止接口没有「保留这一轮」的选项，被停的那一轮不会落库，模型事后完全不知道
   * 自己被打断过。所以只能等用户下一次开口时补一句上下文，让它先看磁盘现状再动手。
   */
  function stopPrompt(id: number): string {
    const { writes, commands } = stopStats(id)
    const did: string[] = []
    if (writes) did.push(`写入/修改了 ${writes} 次文件`)
    if (commands) did.push(`执行了 ${commands} 条命令`)
    const tail = did.length ? `（${did.join('、')}）` : ''
    return `（上一轮你被用户中途停止，没有跑完${tail}。产物可能只写了一半：先看磁盘上的实际内容再继续，不要假设上一步已经完成；也不要重复已经做完的步骤。）`
  }

  /* ---------- 被停止那一轮的本地留档 ---------- */

  /**
   * 服务端的停止接口会把被停的整轮丢掉（含已经流出来的正文），重新打开会话/重启后
   * 只剩一个孤零零的用户气泡，看起来像「最后一次答复不见了」。
   *
   * 所以停止时把那一轮的正文和结算说明按会话存到本地，任何一次加载（REST 历史或
   * SDK 快照）发现这一轮只有提问没答案，就把它们补回原来的位置。
   */
  interface StopSnapshot {
    userText: string
    /** 留档时时间轴里的用户消息条数：少于/多于它说明已经开了新一轮，留档不再适用。 */
    turns?: number
    assistantText: string
    note: string
    assistantId: string
    noteId: string
    at: number
  }

  const STOP_KEY = (id: number): string => `everybuddy.stopped.${id}`
  /** 每帧都会查留档，解析结果缓存起来，避免反复 JSON.parse。 */
  const stopSnapCache = new Map<number, StopSnapshot | null>()

  function saveStopSnapshot(id: number, snapshot: StopSnapshot): void {
    stopSnapCache.set(id, snapshot)
    try {
      localStorage.setItem(STOP_KEY(id), JSON.stringify(snapshot))
    } catch {
      // 隐私模式或配额满了：留档失败不影响当前这一轮，只是重启后看不到结算。
    }
  }

  function loadStopSnapshot(id: number): StopSnapshot | null {
    const cached = stopSnapCache.get(id)
    if (cached !== undefined) return cached
    let parsed: StopSnapshot | null = null
    try {
      const raw = localStorage.getItem(STOP_KEY(id))
      if (raw) {
        const value = JSON.parse(raw) as StopSnapshot
        if (value && typeof value.userText === 'string') parsed = value
      }
    } catch {
      parsed = null
    }
    stopSnapCache.set(id, parsed)
    return parsed
  }

  function clearStopSnapshot(id: number): void {
    stopSnapCache.delete(id)
    try {
      localStorage.removeItem(STOP_KEY(id))
    } catch {
      // 同上，清不掉也只是多一条过期留档。
    }
  }

  /** 本轮（最后一条用户消息之后）已经流出来的助手正文。 */
  function turnAssistantText(id: number): string {
    return turnItems(id)
      .filter(
        (item): item is Extract<TimelineItem, { kind: 'assistant' }> => item.kind === 'assistant'
      )
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join('\n\n')
  }

  function countUsers(items: TimelineItem[]): number {
    return items.filter((item) => item.kind === 'user').length
  }

  function lastUserIndex(items: TimelineItem[]): number {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].kind === 'user') return i
    }
    return -1
  }

  function lastTurnUserText(id: number): string {
    const items = itemsOf(id)
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.kind === 'user') return item.text.trim()
    }
    return ''
  }

  /**
   * 把留档补回时间轴：锚点是「最后一条用户消息」。
   *
   * 被停的那一轮一定是那时的最后一轮；同一句话后来又被发了一次时，留档只属于
   * 前一次，不能补到新的那条下面（否则上一轮的答复会跟着新提问冒出来）。
   */
  function restoreStopped(id: number, items: TimelineItem[]): TimelineItem[] {
    const snap = loadStopSnapshot(id)
    if (!snap || !snap.userText) return items
    let at = -1
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.kind === 'user' && item.text.trim() === snap.userText) {
        at = i
        break
      }
    }
    if (at < 0 || at !== lastUserIndex(items)) return items
    // 留档之后又多出了用户消息：已经开了新一轮，这份留档不再属于屏幕上的最后一轮。
    if (typeof snap.turns === 'number' && countUsers(items) > snap.turns) return items
    const tail = items.slice(at + 1)
    const end = tail.findIndex((item) => item.kind === 'user')
    const seg = end < 0 ? tail : tail.slice(0, end)
    // 这一轮已经有正文或已经有结算说明，说明补过了，别重复追加。
    const done =
      seg.some((item) => item.kind === 'assistant' && item.text.trim()) ||
      seg.some((item) => item.kind === 'note' && item.text.trim() === snap.note.trim())
    if (done) return items
    const inject: TimelineItem[] = []
    if (snap.assistantText.trim()) {
      inject.push({
        kind: 'assistant',
        id: snap.assistantId,
        text: snap.assistantText,
        reasoning: ''
      })
    }
    if (snap.note.trim()) {
      inject.push({ kind: 'note', id: snap.noteId, text: snap.note, tone: 'info' })
    }
    if (!inject.length) return items
    const rest = end < 0 ? [] : tail.slice(end)
    return [...items.slice(0, at + 1), ...inject, ...rest]
  }

  function setStopping(id: number, value: boolean): void {
    const has = stoppingIds.value.includes(id)
    if (value && !has) stoppingIds.value = [...stoppingIds.value, id]
    else if (!value && has) stoppingIds.value = stoppingIds.value.filter((item) => item !== id)
  }

  function isRunning(id: number): boolean {
    return runStore.statusOf(id) === 'running'
  }

  function isKnownRunning(id: number): boolean {
    return isRunning(id) || Boolean(snapshots.get(id)?.run.id) || localRuns.has(id)
  }

  /**
   * SDK 视角还在跑：runStore 是页面状态，SDK 丢结束帧时会比它更早退回 idle，
   * 判断「能不能用服务端历史覆盖」要看 SDK，而不是被卡住的 runStore。
   */
  function sdkRunning(id: number): boolean {
    const run = snapshots.get(id)?.run
    if (!run) return false
    return run.status === 'running' || run.status === 'queued' || run.status === 'stopping'
  }

  /** 服务端历史比内存快照更完整时（多出一轮，或补上了最后一条正文），用服务端的。 */
  function moreComplete(next: TimelineItem[], live: TimelineItem[]): boolean {
    const usersOf = (items: TimelineItem[]): number =>
      items.filter((item) => item.kind === 'user').length
    if (usersOf(next) > usersOf(live)) return true
    return lacksLastReply(live) && !lacksLastReply(next)
  }

  /**
   * 打开会话时把服务端消息灌进来。
   *
   * 这里只认「谁的最后一轮更完整」：服务端历史比 SDK 快照多一轮、或补上了快照缺的正文，
   * 就用服务端的。以前这里还会看 SDK 的 run 状态，一旦那个状态卡在 stopping，完整的
   * 历史就被挡在门外，界面上只剩最后一个提问——正是重启后看到的现象。
   */
  function hydrate(id: number, items: TimelineItem[]): void {
    const current = itemsOf(id)
    const live = snapshots.get(id)
    if (live?.items.length && !moreComplete(items, live.items)) {
      // 快照更新：以它为准，合并时仍把这一轮缺的正文补回去。
      const merged = restoreStopped(id, mergeTimeline(current, live.items, settleGuard(id)))
      if (current !== merged) setTimeline(id, merged)
      return
    }
    if (isKnownRunning(id) && current.length > 0 && !lacksLastReply(items)) return
    const merged = restoreStopped(id, mergeTimeline(current, items, true))
    if (merged !== current) setItems(id, merged)
    // 服务端也还没落上最后一条回复（刚跑完就重启、或写库慢），过一会儿再拉一次。
    scheduleBackfill(id)
  }

  /* ---------- 补拉最后一条回复 ---------- */

  /**
   * 最后一轮只有提问没有答案时，隔几秒重新拉一次服务端历史。
   *
   * 重新打开/重启时最常撞上的就是这种：那一轮 SSE 已经结束、界面也看到过正文，
   * 但服务端落库慢一步，重启后客户端手里只有提问。这里补拉几次，等它写进来。
   */
  const BACKFILL_DELAYS = [1200, 3000, 7000]
  const backfillTimers = new Map<number, ReturnType<typeof setTimeout>>()

  function scheduleBackfill(id: number, index = 0): void {
    if (index >= BACKFILL_DELAYS.length || backfillTimers.has(id)) return
    // 只认 SDK 的运行状态：它丢结束帧时 runStore/localRuns 会一直停在 running，
    // 那正是最需要补拉的时候，不能拿它来挡。
    if (sdkRunning(id)) return
    if (!lacksLastReply(itemsOf(id))) return
    const timer = setTimeout(() => {
      backfillTimers.delete(id)
      if (!lacksLastReply(itemsOf(id)) || sdkRunning(id)) return
      void getConversation(id)
        .then((detail) => {
          if (!detail?.messages?.length) return
          hydrate(id, messagesToTimeline(detail.messages))
        })
        .catch(() => undefined)
        .finally(() => {
          if (lacksLastReply(itemsOf(id))) scheduleBackfill(id, index + 1)
        })
    }, BACKFILL_DELAYS[index] ?? 7000)
    backfillTimers.set(id, timer)
  }

  /* ---------- 队列 ---------- */

  /** 该会话的待发送队列。 */
  function queueOf(id: number | null | undefined): QueuedChat[] {
    return id ? (queues.value[id] ?? EMPTY_QUEUE) : EMPTY_QUEUE
  }

  /** 当前一轮还没结束：把消息排到队尾，等结束自动发出。front=true 插到队首。 */
  function enqueue(
    conversationId: number,
    input: Omit<QueuedChat, 'id'>,
    front = false
  ): QueuedChat {
    const item: QueuedChat = { ...input, id: queueSeq++ }
    const list = queueOf(conversationId)
    queues.value = {
      ...queues.value,
      [conversationId]: front ? [item, ...list] : [...list, item]
    }
    return item
  }

  /** 撤出某一条排队消息。 */
  function dropQueued(conversationId: number, itemId: number): void {
    queues.value = {
      ...queues.value,
      [conversationId]: queueOf(conversationId).filter((item) => item.id !== itemId)
    }
  }

  function clearQueue(conversationId: number): void {
    if (!queues.value[conversationId]?.length) return
    const next = { ...queues.value }
    delete next[conversationId]
    queues.value = next
  }

  /* ---------- 插话（运行中注入本轮，不打断） ---------- */

  function steersOf(id: number | null | undefined): SteerOverlay[] {
    return id ? (steers.value[id] ?? EMPTY_STEERS) : EMPTY_STEERS
  }

  /** 时间轴里最后一条用户消息的原文：插话落库后一定排在它后面。 */
  function lastUserText(id: number): string {
    const items = itemsOf(id)
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]
      if (item?.kind === 'user') return item.text.trim()
    }
    return ''
  }

  function pushSteer(id: number, input: SteerInput): void {
    steerSeq += 1
    const steer: SteerOverlay = {
      ...input,
      id: steerSeq,
      afterText: lastUserText(id),
      injected: false
    }
    steers.value = { ...steers.value, [id]: [...steersOf(id), steer] }
  }

  /** 服务端在步边界注入了这条插话（run_steer 事件）：气泡从「已送达」变成「已注入」。 */
  function markSteerInjected(id: number, text: string): void {
    const wanted = text.trim()
    const list = steersOf(id)
    const hit = list.find((item) => !item.injected && item.content.trim() === wanted)
    if (!hit) return
    steers.value = {
      ...steers.value,
      [id]: list.map((item) => (item === hit ? { ...item, injected: true } : item))
    }
  }

  /**
   * 这条插话是不是已经进了历史；进了就返回那条消息的 id。
   *
   * 落库后的插话是一条普通用户消息（id 形如 `m-<数字>`），而且一定排在投递那一刻
   * 最后一条用户消息之后；找不到那个锚点时只认服务端标过 `steer` 的消息，
   * 免得和更早的同文消息撞车、把没落库的插话误判成已经落库。
   */
  function steerLandedId(steer: SteerOverlay, items: TimelineItem[]): string | null {
    // 落库的是投递用的完整内容（气泡里显示的可能是另一份原文），按内容对。
    const text = steer.content.trim()
    let from = 0
    let anchored = false
    if (steer.afterText) {
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const item = items[i]
        if (item?.kind === 'user' && item.text.trim() === steer.afterText) {
          from = i + 1
          anchored = true
          break
        }
      }
    }
    for (let i = from; i < items.length; i += 1) {
      const item = items[i]
      if (item?.kind !== 'user' || item.text.trim() !== text) continue
      if (anchored || item.steer) return item.id
    }
    return null
  }

  /** 记下这条插话已经落库：之后 SDK 再刷历史，标签也补得回来。 */
  function noteLanded(id: number, itemId: string): void {
    const list = landedSteerIds.value[id] ?? []
    if (list.includes(itemId)) return
    landedSteerIds.value = { ...landedSteerIds.value, [id]: [...list, itemId] }
  }

  /** 该会话里已经落库的插话消息 id：页面据此给历史消息补「插话」标签。 */
  function landedSteerIdsOf(id: number | null | undefined): string[] {
    return id ? (landedSteerIds.value[id] ?? []) : []
  }

  /** 还没进历史的插话：页面按这个画浮层气泡，历史接管后自动撤掉。 */
  function pendingSteersOf(id: number | null | undefined): SteerOverlay[] {
    if (!id) return EMPTY_STEERS
    const list = steersOf(id)
    if (!list.length) return EMPTY_STEERS
    const items = itemsOf(id)
    return list.filter((steer) => steerLandedId(steer, items) === null)
  }

  /**
   * 本轮结束：已经进历史的插话交回历史；没赶上的放回队首并说明一句。
   *
   * 点「立即发送」时这条消息已经从队列里撤掉了，本轮结束浮层又会被清掉——
   * 没赶上步边界的话它就凭空消失了。这里把它放回队列，用户看得见、也能改。
   *
   * 判断要等历史落定：这一轮刚结束时服务端可能还没把注入的插话写进来，
   * 抢在刷新之前下结论会把「已经注入」的插话再发一遍。
   */
  function settleSteers(id: number, autoSend: boolean): void {
    const list = steersOf(id)
    if (!list.length) return
    const items = itemsOf(id)
    const missed: SteerOverlay[] = []
    for (const steer of list) {
      const landedId = steerLandedId(steer, items)
      if (landedId) noteLanded(id, landedId)
      else missed.push(steer)
    }
    clearSteers(id)
    if (!missed.length) return
    void requeueMissedSteers(id, missed, autoSend)
  }

  /** 没赶上本轮时等多久再判定：已确认注入的多等一会儿，等服务端把它写进历史。 */
  const STEER_SETTLE_DELAYS = [1200, 3000]
  const STEER_SETTLE_DELAYS_INJECTED = [1200, 3000, 6000, 10000, 15000]

  async function requeueMissedSteers(
    id: number,
    missed: SteerOverlay[],
    autoSend: boolean
  ): Promise<void> {
    const delays = missed.some((steer) => steer.injected)
      ? STEER_SETTLE_DELAYS_INJECTED
      : STEER_SETTLE_DELAYS
    let waiting = missed
    for (const delay of delays) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      // 会话已删除 / 换账号：时间轴不在了，别再往回塞。
      if (!timelines.value[id]) return
      const items = itemsOf(id)
      waiting = waiting.filter((steer) => {
        const landedId = steerLandedId(steer, items)
        if (landedId) noteLanded(id, landedId)
        return !landedId
      })
      if (!waiting.length) return
    }
    for (const steer of waiting) {
      enqueue(
        id,
        {
          content: steer.content,
          title: steer.title,
          workspace: steer.workspace,
          agentId: steer.agentId,
          modelId: steer.modelId,
          reasoningEffort: steer.reasoningEffort,
          contextLimit: steer.contextLimit,
          attachments: steer.attachments
        },
        true
      )
    }
    const what = waiting.length > 1 ? `有 ${waiting.length} 条插话` : '这条插话'
    pushNote(
      id,
      autoSend ? `${what}没赶上这一轮，已排到队首接着发` : `${what}没赶上这一轮，已放回待发送队列`
    )
    // 正常跑完的那一轮已经结算过队列：补进来的插话得自己再发一次。
    if (autoSend && !controllers.has(id) && !isKnownRunning(id)) drainQueue(id)
  }

  /** 本轮结束后历史已包含这些插话，清掉本机浮层。 */
  function clearSteers(id: number): void {
    if (!steers.value[id]?.length) return
    const next = { ...steers.value }
    delete next[id]
    steers.value = next
  }

  /** 一轮正常结束后，把队首发出去；失败或用户停止时保留队列，交给用户决定。 */
  function drainQueue(conversationId: number): void {
    const next = queueOf(conversationId)[0]
    if (!next) return
    dropQueued(conversationId, next.id)
    void start({
      conversationId,
      workspace: next.workspace,
      prompt: next.content,
      content: next.content,
      agentId: next.agentId,
      modelId: next.modelId,
      reasoningEffort: next.reasoningEffort,
      contextLimit: next.contextLimit,
      attachments: next.attachments
    })
  }

  /* ---------- 订阅中枢 ---------- */

  /**
   * 当前登录态对应的 ChatHub。SDK 客户端换实例（换账号/换服务端）后重建，
   * 否则会把上一份身份的运行事件写回新会话。
   */
  function hubOf(): ChatHub {
    const client = sdkClient()
    if (hub && hubClient === client) return hub
    hubUnsubscribe?.()
    hub?.close()
    hub = client.chats({
      clientId: session.clientId,
      // 队列由本 store 统一驱动，SDK 只负责单轮运行。
      queue: false,
      drainQueueOn: 'never'
    })
    hubClient = client
    hubUnsubscribe = hub.subscribe(applySnapshot)
    return hub
  }

  function applySnapshot(snapshot: ChatHubSnapshot): void {
    const id = snapshot.conversationId
    // 收尾时 SDK 会用历史整表替换时间轴，服务端落库若晚一步，刚流出来的正文会丢。
    // 先按上一条时间轴把这一轮补回来，再落快照；刚结束的 20 秒里，连「这一轮用户消息
    // 都还没进历史」这种更旧的历史也拒收，否则屏幕上的最后一问一答会整段消失又冒出来。
    const items = restoreStopped(
      id,
      mergeTimeline(timelines.value[id] ?? EMPTY, snapshot.items, settleGuard(id))
    )
    if (items !== snapshot.items) snapshot = { ...snapshot, items }
    snapshots.set(id, snapshot)
    if (timelines.value[id] !== snapshot.items) setTimeline(id, snapshot.items)
    setStopping(id, snapshot.run.stopping || snapshot.run.status === 'stopping')

    // SDK 丢了 run_finished 时 run() 会一直挂着，但它自己的 status 已经退回 idle：
    // 只要本轮已经有正文，就以它为准收尾，别让界面一直转「正在生成」。
    const run = snapshot.run
    if (run.status === 'running' || run.id) seenRunning.add(id)
    const idle =
      !run.id && run.status !== 'running' && run.status !== 'queued' && run.status !== 'stopping'
    const startedAt = localStartedAt.get(id) ?? 0
    if (
      localRuns.has(id) &&
      idle &&
      (itemsHaveReply(items) || Date.now() - startedAt > 4000) &&
      (seenRunning.has(id) || Date.now() - startedAt > 3000)
    ) {
      const hook = idleHooks.get(id)
      if (hook) {
        idleHooks.delete(id)
        hook()
      }
    }

    if (snapshot.run.remote && snapshot.run.id) {
      trackRemote(id, snapshot)
    } else if (remoteRuns.has(id)) {
      finishRemote(id, snapshot)
    }

    // 快照停在「最后一问没有答复」：可能是服务端还没落库，补拉几次等它写进来。
    if (!sdkRunning(id) && lacksLastReply(items)) scheduleBackfill(id)

    // 切走、也没在跑的会话：SDK 自己会断订阅，这里只要把快照清出缓存。
    if (watched !== id && !isKnownRunning(id) && !queueOf(id).length) {
      snapshots.delete(id)
    }
  }

  function releaseRemote(id: number): void {
    remoteRuns.delete(id)
    const release = remoteReleases.get(id)
    remoteReleases.delete(id)
    release?.()
  }

  /** 页面打开某条会话时调用：把 SDK 的订阅切到这条会话。 */
  function watch(id: number): void {
    watched = id
    void hubOf()
      .focus(id)
      .catch(() => undefined)
  }

  /** 远端发起的运行：登记运行状态并保活本机 socket；结束时结算。 */
  function trackRemote(id: number, snapshot: ChatHubSnapshot): void {
    if (!remoteRuns.has(id)) {
      remoteRuns.add(id)
      if (!remoteReleases.has(id)) {
        remoteReleases.set(
          id,
          retainClientSocket(session.clientId, () => undefined)
        )
      }
      if (!localRuns.has(id) && !isRunning(id)) {
        runStore.begin(id, snapshot.run.workspace || snapshot.conversation?.workspace || '')
      }
    }
  }

  /** 远端运行结束：按最后一条 note 判断是正常完成、停止还是出错。 */
  function finishRemote(id: number, snapshot: ChatHubSnapshot): void {
    releaseRemote(id)
    settledAt.set(id, Date.now())
    const last = snapshot.items[snapshot.items.length - 1]
    if (last?.kind === 'note') {
      // 本轮已结束：进历史的插话交回历史，没赶上的放回队列。
      settleSteers(id, false)
      const error = last.text || (last.tone === 'error' ? '执行失败' : '已停止')
      runStore.finish(id, 'failed', error)
      return
    }
    settleSteers(id, true)
    runStore.finish(id, 'done', '')
    // 远端正常跑完也接着发本机排队的消息；停止/失败时保留队列。
    drainQueue(id)
  }

  /* ---------- 停止 / 重置 ---------- */

  /** 停止走服务端：本机和其他终端的订阅都会收到 run_stopped。 */
  function stop(id: number): void {
    // 点停止是要把这一串都停下：队列先清掉，避免停完又冒出新的一轮。
    // 已投递的插话不在这里丢：本轮收尾时没进历史的会放回队列，用户看得见也能改。
    clearQueue(id)
    const controller = controllers.get(id)
    if (controller) {
      // 本机发起：abort 会走 start 里挂的 onAbort，由会话请求服务端停止。
      controller.abort()
      return
    }
    // 远端发起的运行也允许在本机停止；会话已回收时 SDK 直接请求服务端。
    void hubOf()
      .stop({ conversationId: id, clearQueue: true })
      .catch(() => undefined)
  }

  /** 某个会话是不是正处于「点了停止、还没停下来」的那一段。 */
  function isStopping(id: number): boolean {
    return stoppingIds.value.includes(id)
  }

  /** 换账号：所有运行都属于旧身份，全部停掉并清空缓存。 */
  function reset(): void {
    const entries = [...controllers.values()]
    controllers.clear()
    for (const controller of entries) controller.abort()
    for (const release of releases.values()) release()
    releases.clear()
    // 远端运行没有本机控制器，换账号后也要把运行状态和保活连接收掉。
    for (const id of [...remoteRuns]) {
      runStore.finish(id, 'failed', '已停止')
      releaseRemote(id)
    }
    hubUnsubscribe?.()
    hubUnsubscribe = null
    hub?.close()
    hub = null
    hubClient = null
    for (const timer of backfillTimers.values()) clearTimeout(timer)
    backfillTimers.clear()
    stopSnapCache.clear()
    snapshots.clear()
    localRuns.clear()
    stoppedPrompts.clear()
    settledAt.clear()
    stoppingIds.value = []
    timelines.value = {}
    queues.value = {}
    steers.value = {}
    landedSteerIds.value = {}
    watched = null
  }

  function forget(id: number): void {
    const backfill = backfillTimers.get(id)
    if (backfill) clearTimeout(backfill)
    backfillTimers.delete(id)
    clearStopSnapshot(id)
    stop(id)
    clearQueue(id)
    clearSteers(id)
    const nextLanded = { ...landedSteerIds.value }
    delete nextLanded[id]
    landedSteerIds.value = nextLanded
    snapshots.delete(id)
    settledAt.delete(id)
    stoppedPrompts.delete(id)
    hubOf().evict(id)
    runStore.acknowledge(id)
    const next = { ...timelines.value }
    delete next[id]
    timelines.value = next
  }

  /* ---------- 发起一轮 ---------- */

  /**
   * 跑一轮对话：由 SDK 会话发起运行并等待本轮结束落库后结算。
   * 返回结果而不是抛错，页面统一用它决定提示什么。
   * 运行状态、绿色 loading 和跑完的绿点都由 runStore 记录。
   */
  async function start(input: ChatRunInput): Promise<ChatRunOutcome> {
    const id = input.conversationId
    if (controllers.has(id) || isKnownRunning(id)) {
      return {
        conversationId: id,
        ok: false,
        stopped: false,
        error: '这个会话正在运行',
        title: '',
        summary: ''
      }
    }
    const chat = hubOf()
    const controller = input.controller ?? new AbortController()
    controllers.set(id, controller)
    localRuns.add(id)
    runStore.begin(id, input.workspace, controller)
    // 上一轮被用户停掉时留了一句上下文：这次开口顺手带给模型，
    // 只改发给服务端的正文，用户气泡仍然是原话（displayText）。
    const carried = stoppedPrompts.get(id)
    if (carried) stoppedPrompts.delete(id)
    const content = carried ? `${carried}\n\n${input.content}` : input.content
    releases.set(
      id,
      retainClientSocket(session.clientId, () => undefined)
    )

    /** 这一轮是不是用户亲手点的停止（换账号 reset 不算，不该触发收尾）。 */
    let userStopped = false
    const stopOnAbort = (): void => {
      // 换账号 reset 会先摘引用再 abort：那时不再请求服务端，避免误停新账号的运行。
      if (controllers.get(id) !== controller) return
      userStopped = true
      void chat.stop({ conversationId: id }).catch(() => undefined)
    }
    controller.signal.addEventListener('abort', stopOnAbort, { once: true })

    let outcome: ChatRunOutcome = {
      conversationId: id,
      ok: false,
      stopped: false,
      error: '',
      title: '',
      summary: ''
    }
    try {
      await clientSocketOpened()
      if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError')
      localStartedAt.set(id, Date.now())
      // 正常路径由 chat.run() 返回；SDK 丢结束帧时由 applySnapshot 的 idle 信号兜底。
      const settled = new Promise<void>((resolve) => idleHooks.set(id, resolve))
      const runner = chat.run({
        conversationId: id,
        content,
        // 没选智能体时不带 agentId，SDK 会把 body 里的 agentId 置空，由服务端用它自己的默认智能体。
        agentId: input.agentId?.trim() || undefined,
        clientId: session.clientId,
        modelId: input.modelId,
        reasoningEffort: input.reasoningEffort,
        contextLimit: input.contextLimit,
        attachments: input.attachments,
        toolResults: input.toolResults,
        // 用户气泡展示提示词；提交答案时没有气泡，直接发 toolResults。
        displayText: input.prompt,
        workspace: input.workspace,
        onEvent: (event) => {
          // 插话在步边界生效：浮层气泡据此从「已送达」变成「已注入」。
          if (event.type === 'run_steer' && event.text) markSteerInjected(id, event.text)
          input.onEvent?.(event)
        }
      })
      type Settled =
        | { kind: 'run'; result: ChatRunOutcome; error: null }
        | { kind: 'bad'; result: null; error: unknown }
        | { kind: 'idle'; result: null; error: null }
      const first = await Promise.race<Settled>([
        runner.then(
          (result): Settled => ({ kind: 'run', result, error: null }),
          (error): Settled => ({ kind: 'bad', result: null, error })
        ),
        settled.then((): Settled => ({ kind: 'idle', result: null, error: null }))
      ])
      if (first.kind === 'idle') {
        // 兜底收尾：SDK 的 Promise 不会再回来，挂个 catch 消化掉它可能迟到的结果。
        void runner.catch(() => undefined)
        const conversation = snapshots.get(id)?.conversation
        // 用户点的停止同样会让 SDK 退回 idle，不能把它当成正常跑完，否则停止结算会丢。
        outcome = userStopped
          ? {
              conversationId: id,
              ok: false,
              stopped: true,
              error: '已停止',
              title: conversation?.title || '',
              summary: lastReplyText(id)
            }
          : {
              conversationId: id,
              ok: true,
              stopped: false,
              error: '',
              title: conversation?.title || '',
              summary: lastReplyText(id)
            }
      } else if (first.kind === 'bad') {
        throw first.error
      } else {
        const result = first.result
        outcome = {
          conversationId: id,
          ok: result.ok,
          stopped: result.stopped,
          error: result.error,
          title: result.title,
          summary: result.summary
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        outcome = {
          conversationId: id,
          ok: false,
          stopped: true,
          error: '已停止',
          title: '',
          summary: ''
        }
        // 这一轮的结算统一放到 try/finally 之后，避免两条路径各写一遍。
      } else {
        outcome = {
          conversationId: id,
          ok: false,
          stopped: false,
          error: err instanceof Error ? err.message : '发送失败',
          title: '',
          summary: ''
        }
      }
      // 不 await：等它会把输入框多锁一两秒，气泡的 id 换好了会自己渲染出编辑按钮。
      void syncUserMessageIds(id)
    } finally {
      controller.signal.removeEventListener('abort', stopOnAbort)
      controllers.delete(id)
      localRuns.delete(id)
      idleHooks.delete(id)
      localStartedAt.delete(id)
      seenRunning.delete(id)
      const release = releases.get(id)
      releases.delete(id)
      release?.()
      runStore.finish(id, outcome.ok ? 'done' : 'failed', outcome.error)
      // 本轮结束：插话要么已随历史落库（交回历史），要么没赶上步边界（放回队首）。
      settleSteers(id, outcome.ok)
      // 这一轮刚落库：接下来刷回来的历史可能还落后一版，先开一小段保护窗。
      settledAt.set(id, Date.now())
      // 正常跑完就接着发排队的那几条；停止/失败时保留队列，等用户处理。
      if (outcome.ok) drainQueue(id)
      // 页面已经切走且没有后续任务时，快照就不必留着。
      if (watched !== id && !controllers.has(id) && !queueOf(id).length) {
        snapshots.delete(id)
      }
    }
    // 用户亲手停的这一轮：先给一句落地说明，再把「被打断」这件事挂到下一条消息前面。
    // 走这里而不是只写在 catch 里——SDK 有时是正常返回 stopped，有时是抛 AbortError。
    if (userStopped && outcome.stopped) {
      // 模型自己已经收过尾就不必再教它一遍，只在它被打断得没来得及说话时补上下文。
      const silent = !turnHasText(id)
      dropStoppedNote(id)
      const recap = stopRecap(id)
      pushNote(id, recap)
      if (silent) stoppedPrompts.set(id, stopPrompt(id))
      // 服务端把这一轮整段丢了，本地留一份，重启/切回来时补上。
      saveStopSnapshot(id, {
        userText: lastTurnUserText(id),
        turns: countUsers(itemsOf(id)),
        assistantText: turnAssistantText(id),
        note: recap,
        assistantId: nextId('assistant'),
        noteId: nextId('note'),
        at: Date.now()
      })
    } else if (outcome.ok) {
      // 正常跑完的这一轮服务端会落库，之前的停止留档就不需要了。
      clearStopSnapshot(id)
    }
    return outcome
  }

  /* ---------- 用户气泡 id 对位 ---------- */

  /**
   * 把本地临时用户气泡（`local-1` / `user-1`）对齐成服务端的 `m-<消息id>`。
   *
   * 本轮成功结束时 ChatSession 会刷新历史整表替换；中途停下/失败不刷新，
   * 气泡就一直是本地 id，编辑按钮（依赖 `m-<数字>`）要等重新进入会话才出现。
   * 这里只改 id 不重建时间轴，已经流出来的正文、工具卡片都保留。
   */
  async function mergeServerUserIds(id: number): Promise<boolean> {
    const detail = await getConversation(id).catch(() => null)
    if (!detail) return false
    const items = itemsOf(id)
    if (!items.length) return false
    const claimed = new Set(items.filter((item) => item.kind === 'user').map((item) => item.id))
    // 按内容配对，而不是按序号：上一轮若没落库，序号会整体错位，套错 id 会回退到别人的位置。
    const unclaimed = detail.messages
      .filter((message) => message.role === 'user')
      .map((message) => ({ id: `m-${message.id}`, content: message.content }))
      .filter((message) => !claimed.has(message.id))
    const next = items.map((item) => {
      // 已经是服务端 id 的（历史消息）不用动
      if (item.kind !== 'user' || /^m-\d+$/.test(item.id)) return item
      const match = unclaimed.findIndex((message) => message.content === item.text)
      if (match < 0) return item
      return { ...item, id: unclaimed.splice(match, 1)[0].id }
    })
    setItems(id, next)
    return !next.some((item) => item.kind === 'user' && !/^m-\d+$/.test(item.id))
  }

  /**
   * 发起失败时补一次 id 对位。
   * 服务端可能在本轮结束时才落库，所以给两次延迟重试；不阻塞调用方，避免拖慢输入框解锁。
   */
  async function syncUserMessageIds(id: number): Promise<void> {
    // 服务端可能在连接断开后才把这一轮写库，所以隔一小会儿再补两次。
    for (const delay of [0, 800, 2500]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      if (!itemsOf(id).some((item) => item.kind === 'user' && !/^m-\d+$/.test(item.id))) return
      if (await mergeServerUserIds(id)) return
    }
  }

  return {
    timelines,
    itemsOf,
    setItems,
    isRunning,
    hydrate,
    watch,
    queueOf,
    isStopping,
    steersOf,
    pendingSteersOf,
    landedSteerIdsOf,
    pushSteer,
    clearSteers,
    enqueue,
    dropQueued,
    clearQueue,
    drainQueue,
    stop,
    reset,
    forget,
    start
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useChatRunStore, import.meta.hot))
}
