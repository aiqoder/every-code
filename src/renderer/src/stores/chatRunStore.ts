import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref } from 'vue'
import type { ChatHub, ChatHubSnapshot } from 'chengzi-agent-sdk/browser'
import type { ChatAttachmentInput, ChatEvent, ChatToolResult } from '@/api/chat'
import { getConversation } from '@/api/conversations'
import { clientSocketOpened, retainClientSocket } from '@/lib/clientSocket'
import { sdkClient } from '@/lib/sdk'
import { nextId, type TimelineItem } from '@/views/chat/types'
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
  /** 随本轮一起发的图片 / 文件 */
  attachments?: ChatAttachmentInput[]
  toolResults?: ChatToolResult[]
  /** 定时任务手动运行会带着页面给的句柄进来 */
  controller?: AbortController
  onEvent?: (event: ChatEvent) => void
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
  /** 入队时带的附件 */
  attachments?: ChatAttachmentInput[]
}

const EMPTY_QUEUE: QueuedChat[] = []

/**
 * 聊天运行中心：运行不再挂在 ChatView 或单次请求上。
 *
 * 订阅由 SDK 的 ChatHub 托管：它内部始终只订阅一条会话（当前页面上这条），
 * 切会话时旧的连接自己断、新的接上，切回时用游标补齐切走期间的过程事件。
 * 这里只把快照映射成页面用的时间轴、队列和运行状态。
 *
 * - 切会话/切空间后运行继续，回来还能看到实时过程；
 * - 会话列表用 runStore 的状态显示绿色 loading / 绿点；
 * - 跑完按目录记一条，终端/待办胶囊据此跳回对话；
 * - 手机等其他终端发起/停止的运行实时同步到本机。
 */
export const useChatRunStore = defineStore('chatRuns', () => {
  const session = useSessionStore()
  const runStore = useRunStore()

  /** 按会话缓存的时间轴。正在运行的会话由这里驱动，页面只负责渲染。 */
  const timelines = ref<Record<number, TimelineItem[]>>({})
  /** 按会话的待发送队列：一轮没跑完时后续消息先排着，跑完自动接着发。 */
  const queues = ref<Record<number, QueuedChat[]>>({})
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
   * 打开会话时把服务端消息灌进来。
   * 该会话正在跑（本机或远端）就保持实时时间轴，别被一次慢请求覆盖掉。
   */
  function hydrate(id: number, items: TimelineItem[]): void {
    // SDK 已经在这条会话上跑过（哪怕只是刚 focus 完读了历史），以它的时间轴为准：
    // 它比这次 REST 返回的内容更新，也带着还没落库的流式过程。
    const live = snapshots.get(id)
    if (live?.items.length) {
      if (itemsOf(id) !== live.items) setTimeline(id, live.items)
      return
    }
    // 正在跑就保护实时时间轴；本地还没有任何内容时仍要落历史，否则页面会一直空白。
    if (isKnownRunning(id) && itemsOf(id).length > 0) return
    setItems(id, items)
  }

  /* ---------- 队列 ---------- */

  /** 该会话的待发送队列。 */
  function queueOf(id: number | null | undefined): QueuedChat[] {
    return id ? (queues.value[id] ?? EMPTY_QUEUE) : EMPTY_QUEUE
  }

  /** 当前一轮还没结束：把消息排到队尾，等结束自动发出。 */
  function enqueue(conversationId: number, input: Omit<QueuedChat, 'id'>): QueuedChat {
    const item: QueuedChat = { ...input, id: queueSeq++ }
    queues.value = {
      ...queues.value,
      [conversationId]: [...queueOf(conversationId), item]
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
    snapshots.set(id, snapshot)
    if (timelines.value[id] !== snapshot.items) setTimeline(id, snapshot.items)
    setStopping(id, snapshot.run.stopping || snapshot.run.status === 'stopping')

    if (snapshot.run.remote && snapshot.run.id) {
      trackRemote(id, snapshot)
    } else if (remoteRuns.has(id)) {
      finishRemote(id, snapshot)
    }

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
    const last = snapshot.items[snapshot.items.length - 1]
    if (last?.kind === 'note') {
      const error = last.text || (last.tone === 'error' ? '执行失败' : '已停止')
      runStore.finish(id, 'failed', error)
      return
    }
    runStore.finish(id, 'done', '')
    // 远端正常跑完也接着发本机排队的消息；停止/失败时保留队列。
    drainQueue(id)
  }

  /* ---------- 停止 / 重置 ---------- */

  /** 停止走服务端：本机和其他终端的订阅都会收到 run_stopped。 */
  function stop(id: number): void {
    // 点停止是要把这一串都停下：队列一起清掉，避免停完又自动冒出新的一轮。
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
    snapshots.clear()
    localRuns.clear()
    stoppingIds.value = []
    timelines.value = {}
    queues.value = {}
    watched = null
  }

  function forget(id: number): void {
    stop(id)
    clearQueue(id)
    snapshots.delete(id)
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
    releases.set(
      id,
      retainClientSocket(session.clientId, () => undefined)
    )

    const stopOnAbort = (): void => {
      // 换账号 reset 会先摘引用再 abort：那时不再请求服务端，避免误停新账号的运行。
      if (controllers.get(id) !== controller) return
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
      const result = await chat.run({
        conversationId: id,
        content: input.content,
        // 没选智能体时不带 agentId，SDK 会把 body 里的 agentId 置空，由服务端用它自己的默认智能体。
        agentId: input.agentId?.trim() || undefined,
        clientId: session.clientId,
        modelId: input.modelId,
        attachments: input.attachments,
        toolResults: input.toolResults,
        // 用户气泡展示提示词；提交答案时没有气泡，直接发 toolResults。
        displayText: input.prompt,
        workspace: input.workspace,
        onEvent: input.onEvent
      })
      outcome = {
        conversationId: id,
        ok: result.ok,
        stopped: result.stopped,
        error: result.error,
        title: result.title,
        summary: result.summary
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
        pushNote(id, '已停止')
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
      const release = releases.get(id)
      releases.delete(id)
      release?.()
      runStore.finish(id, outcome.ok ? 'done' : 'failed', outcome.error)
      // 正常跑完就接着发排队的那几条；停止/失败时保留队列，等用户处理。
      if (outcome.ok) drainQueue(id)
      // 页面已经切走且没有后续任务时，快照就不必留着。
      if (watched !== id && !controllers.has(id) && !queueOf(id).length) {
        snapshots.delete(id)
      }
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
