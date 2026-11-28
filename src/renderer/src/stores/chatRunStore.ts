import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref } from 'vue'
import type { ChatEvent, ChatToolResult } from '@/api/chat'
import type { LocalAgentManifest } from '@shared/capability'
import { startRun, stopRun, subscribeRunEvents, type RunFrame } from '@/api/runs'
import type { ChatAttachmentInput } from '@/api/chat'
import { getConversation } from '@/api/conversations'
import { clientSocketOpened, retainClientSocket } from '@/lib/clientSocket'
import { applyChatEvent, messagesToTimeline } from '@/views/chat/applyEvent'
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
  agentId: string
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
  /** 入队时选中的本机智能体包 id；留空表示没有可用包 */
  agentId: string
  /** 入队时选中的模型 */
  modelId?: number
  /** 入队时带的附件 */
  attachments?: ChatAttachmentInput[]
}

const EMPTY_QUEUE: QueuedChat[] = []

/** 一轮运行的结算结果，由订阅侧在运行落库后交给发起方。 */
interface RunEnd {
  ok: boolean
  stopped: boolean
  error: string
  title: string
  summary: string
}

interface RunWaiter {
  resolve: (end: RunEnd) => void
  onEvent?: (event: ChatEvent) => void
}

/**
 * 一条会话的常驻事件订阅。发起走 POST /runs，事件统一从 /runs/events 接收；
 * 别的终端（手机）发起的运行也从这里推过来，双端实时看到同一轮。
 */
interface Channel {
  id: number
  closed: boolean
  /** 页面正在看这条会话：切走后没在跑就关掉订阅 */
  watched: boolean
  attempt: AbortController | null
  cursorRun: string
  cursorSeq: number
  activeRunId: string
  /** 当前运行不是本机发起的 */
  remote: boolean
  /** 本机刚 POST 了 /runs，等第一帧认领 */
  localPending: boolean
  /** 远端运行等 run_started 后拉历史补对方用户气泡 */
  remoteHydratePending: boolean
  stopped: boolean
  error: string
  /** 帧处理串行化：拉历史期间到达的事件先排队 */
  chain: Promise<void>
  delay: number
  waiters: Map<string, RunWaiter>
  /** 远端运行期间自己占一份 socket，页面卸载后工具帧仍能回写 */
  release: (() => void) | null
}

/**
 * 聊天运行中心：运行不再挂在 ChatView 或单次请求上。
 *
 * 换空间会重挂载整个对话页，如果流跟着页面走，切项目就等于中断运行。
 * 这里把「时间轴 + 常驻订阅 + socket 保活」放到全局 store：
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
   * 本机的 abort 会让运行状态当场变 false，可服务端可能还要一两秒才真正停下，
   * 所以这里单独记一份，输入框据此显示「正在停止会话…」，直到真正结束才复位。
   */
  const stoppingIds = ref<number[]>([])
  const stopTimers = new Map<number, ReturnType<typeof setTimeout>>()
  let queueSeq = 0
  const controllers = new Map<number, AbortController>()
  /** 本机发起的运行期间占一份 socket 连接，页面卸载后工具帧仍能回写。 */
  const releases = new Map<number, () => void>()
  const channels = new Map<number, Channel>()

  function itemsOf(id: number): TimelineItem[] {
    return timelines.value[id] ?? EMPTY
  }

  function setItems(id: number, items: TimelineItem[]): void {
    timelines.value = { ...timelines.value, [id]: items }
  }

  function isRunning(id: number): boolean {
    return runStore.statusOf(id) === 'running'
  }

  /**
   * 打开会话时把服务端消息灌进来。
   * 该会话正在跑（本机或远端）就保持实时时间轴，别被一次慢请求覆盖掉。
   */
  function hydrate(id: number, items: TimelineItem[]): void {
    // 正在跑就保护实时时间轴，但本地还没有任何内容时（刚打开会话、或订阅曾失效）
    // 仍要落历史，否则页面会一直空白，只能靠切走再切回来才看得见记录。
    const running = isRunning(id) || Boolean(channels.get(id)?.activeRunId)
    if (running && itemsOf(id).length > 0) return
    setItems(id, items)
  }

  function pushNote(id: number, text: string): void {
    setItems(id, [...itemsOf(id), { kind: 'note', id: nextId('note'), text, tone: 'info' }])
  }

  function pushErrorNote(id: number, text: string): void {
    setItems(id, [...itemsOf(id), { kind: 'note', id: nextId('err'), text, tone: 'error' }])
  }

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

  /** 停止走服务端：本机和其他终端的订阅都会收到 run_stopped。 */
  function stop(id: number): void {
    // 已经在停：忽略重复点击，免得每点一下都再发一次停请求，看着像卡住。
    if (stoppingIds.value.includes(id)) return
    markStopping(id)
    // 点停止是要把这一串都停下：队列一起清掉，避免停完又自动冒出新的一轮。
    clearQueue(id)
    const controller = controllers.get(id)
    if (controller) {
      // 本机发起：abort 会触发 start 里挂的 stopRun；POST 前中止则直接走 catch。
      controller.abort()
    } else {
      // 远端发起的运行也允许在本机停止。
      void stopRun(id).catch(() => undefined)
    }
  }

  function markStopping(id: number): void {
    stoppingIds.value = [...stoppingIds.value, id]
    const prev = stopTimers.get(id)
    if (prev) clearTimeout(prev)
    // 兜底：服务端迟迟不回 idle（运行卡死、连接断了）也不能一直显示「正在停止」。
    stopTimers.set(
      id,
      setTimeout(() => clearStopping(id), 15000)
    )
  }

  function clearStopping(id: number): void {
    const timer = stopTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      stopTimers.delete(id)
    }
    if (!stoppingIds.value.includes(id)) return
    stoppingIds.value = stoppingIds.value.filter((item) => item !== id)
  }

  /** 某个会话是不是正处于「点了停止、还没停下来」的那一段。 */
  function isStopping(id: number): boolean {
    return stoppingIds.value.includes(id)
  }

  /* ---------- 常驻订阅 ---------- */

  function ensureChannel(id: number): Channel {
    const existing = channels.get(id)
    if (existing && !existing.closed) return existing
    const ch: Channel = {
      id,
      closed: false,
      watched: false,
      attempt: null,
      cursorRun: '',
      cursorSeq: 0,
      activeRunId: '',
      remote: false,
      localPending: false,
      remoteHydratePending: false,
      stopped: false,
      error: '',
      chain: Promise.resolve(),
      delay: 0,
      waiters: new Map(),
      release: null
    }
    channels.set(id, ch)
    void pumpChannel(ch)
    return ch
  }

  function closeChannel(ch: Channel): void {
    if (ch.closed) return
    ch.closed = true
    ch.attempt?.abort()
    ch.release?.()
    ch.release = null
    channels.delete(ch.id)
    for (const waiter of ch.waiters.values()) {
      waiter.resolve({ ok: false, stopped: true, error: '已停止', title: '', summary: '' })
    }
    ch.waiters.clear()
    clearStopping(ch.id)
  }

  /** 订阅循环：断开后带游标重连，服务端只补游标之后的事件。 */
  async function pumpChannel(ch: Channel): Promise<void> {
    while (!ch.closed) {
      const attempt = new AbortController()
      ch.attempt = attempt
      try {
        await subscribeRunEvents(ch.id, {
          after: ch.cursorRun ? `${ch.cursorRun}:${ch.cursorSeq}` : undefined,
          signal: attempt.signal,
          onFrame: (frame) => {
            ch.chain = ch.chain.then(() => handleFrame(ch, frame)).catch(() => undefined)
          }
        })
        ch.delay = 1000
      } catch {
        // 连接失败/中断：退避后带游标重连
      }
      if (ch.closed) return
      const wait = ch.delay
      ch.delay = Math.min(Math.max(wait, 1000) * 2, 15000)
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }

  /**
   * 页面打开某条会话时调用：保证它在订阅中，同时关掉既没在看、也没在跑的订阅。
   * 正在跑的会话（本机或远端）订阅保留，切走也能继续收事件。
   */
  function watch(id: number): void {
    // 先建通道再打标记：ensureChannel 新建的通道初始 watched=false，
    // 若先标记后建通道，新通道会被下面的清理循环当场关闭，订阅直接 abort。
    ensureChannel(id)
    for (const ch of channels.values()) ch.watched = ch.id === id
    for (const ch of [...channels.values()]) {
      if (!ch.watched && !ch.activeRunId && !ch.waiters.size && !queueOf(ch.id).length) {
        closeChannel(ch)
      }
    }
  }

  /** 远端发起的运行：拉一次历史补上对方的用户气泡，并登记运行状态。 */
  async function hydrateRemoteRun(ch: Channel): Promise<void> {
    const detail = await getConversation(ch.id).catch(() => null)
    if (ch.closed) return
    if (detail) setItems(ch.id, messagesToTimeline(detail.messages))
    runStore.begin(ch.id, detail?.workspace || '')
  }

  /** 一轮结束（idle 表示服务端已落库）：拉历史对齐时间轴，结算发起方与运行状态。 */
  async function finalizeRun(ch: Channel): Promise<void> {
    const id = ch.id
    const runId = ch.activeRunId
    const wasRemote = ch.remote
    const stopped = ch.stopped
    const error = ch.error
    ch.activeRunId = ''
    ch.remote = false
    ch.localPending = false
    ch.remoteHydratePending = false
    ch.stopped = false
    ch.error = ''
    clearStopping(id)
    const detail = await getConversation(id).catch(() => null)
    if (detail) setItems(id, messagesToTimeline(detail.messages))
    if (stopped) pushNote(id, '已停止')
    else if (error) pushErrorNote(id, error)
    const ok = !stopped && !error
    const title = detail?.title || ''
    const summary = detail
      ? [...detail.messages].reverse().find((item) => item.role === 'assistant' && item.content)
          ?.content || ''
      : ''
    const waiter = ch.waiters.get(runId)
    ch.waiters.delete(runId)
    if (wasRemote) {
      runStore.finish(id, ok ? 'done' : 'failed', stopped ? '已停止' : error)
      ch.release?.()
      ch.release = null
      if (ok) drainQueue(id)
    }
    waiter?.resolve({ ok, stopped, error: stopped ? '已停止' : error, title, summary })
    if (!ch.watched && !ch.waiters.size && !ch.activeRunId && !queueOf(id).length) {
      closeChannel(ch)
    }
  }

  async function handleFrame(ch: Channel, frame: RunFrame): Promise<void> {
    if (ch.closed) return
    if (frame.type === 'idle') {
      // 运行结束后服务端才会推 idle，此时本轮消息已落库，可以安全对齐。
      if (ch.activeRunId) await finalizeRun(ch)
      return
    }
    const runId = frame.runId || ''
    if (!runId) return
    if (runId === ch.cursorRun && (frame.seq ?? 0) <= ch.cursorSeq) return
    ch.cursorRun = runId
    ch.cursorSeq = frame.seq ?? 0

    if (runId !== ch.activeRunId) {
      ch.activeRunId = runId
      ch.stopped = false
      ch.error = ''
      if (ch.localPending) {
        // 本机发起：用户气泡已就位，运行状态由 start 登记
        ch.localPending = false
        ch.remote = false
      } else {
        // 其他终端发起的运行：标记跟踪，等 run_started 拉历史补用户气泡
        ch.remote = true
        ch.remoteHydratePending = true
        // 这轮运行的工具可能就在本机执行：保活 socket，页面卸载也不断连。
        if (!ch.release) ch.release = retainClientSocket(session.clientId, () => undefined)
      }
    }
    const waiter = ch.waiters.get(runId)
    waiter?.onEvent?.(frame)
    if (frame.type === 'run_accepted') return
    if (frame.type === 'run_started') {
      if (ch.remoteHydratePending) {
        ch.remoteHydratePending = false
        await hydrateRemoteRun(ch)
      }
      return
    }
    if (frame.type === 'run_stopped') {
      ch.stopped = true
      return
    }
    if (frame.type === 'run_finished') return
    if (frame.type === 'error') ch.error = frame.error || frame.text || '执行失败'
    setItems(ch.id, applyChatEvent(itemsOf(ch.id), frame))
  }

  /**
   * 把本地临时用户气泡（`user-1`）对齐成服务端的 `m-<消息id>`。
   *
   * 本轮开始时用户气泡先按本地 id 入队，只有跑完成功拉一次会话才会整表换成 `m-xxx`；
   * 中途停下/失败走的是 catch 分支，不拉会话，气泡就一直是本地 id，
   * 编辑按钮（依赖 `m-<数字>`）要等重新进入会话才出现。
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

  /** 换账号：所有运行都属于旧身份，全部停掉并清空缓存。 */
  function reset(): void {
    // 先摘掉引用再 abort：start 挂的 stopRun 监听据此判断身份已换，不再请求旧运行。
    const entries = [...controllers.values()]
    controllers.clear()
    for (const controller of entries) controller.abort()
    for (const release of releases.values()) release()
    releases.clear()
    for (const ch of [...channels.values()]) closeChannel(ch)
    for (const id of [...stoppingIds.value]) clearStopping(id)
    timelines.value = {}
    queues.value = {}
  }

  function forget(id: number): void {
    stop(id)
    clearQueue(id)
    const ch = channels.get(id)
    if (ch) closeChannel(ch)
    runStore.acknowledge(id)
    const next = { ...timelines.value }
    delete next[id]
    timelines.value = next
  }

  /**
   * 跑一轮对话：POST /runs 发起，等订阅侧确认本轮结束并落库后结算。
   * 返回结果而不是抛错，页面统一用它决定提示什么。
   * 运行状态、绿色 loading 和跑完的绿点都由 runStore 记录。
   */
  async function start(input: ChatRunInput): Promise<ChatRunOutcome> {
    const id = input.conversationId
    const ch = ensureChannel(id)
    if (controllers.has(id) || isRunning(id) || ch.activeRunId) {
      return {
        conversationId: id,
        ok: false,
        stopped: false,
        error: '这个会话正在运行',
        title: '',
        summary: ''
      }
    }
    const controller = input.controller ?? new AbortController()
    controllers.set(id, controller)
    // 新一轮开跑：上一轮的「正在停止」标记到此为止。
    clearStopping(id)
    runStore.begin(id, input.workspace, controller)
    releases.set(
      id,
      retainClientSocket(session.clientId, () => undefined)
    )

    const items = [...itemsOf(id)]
    if (input.prompt)
      items.push({
        kind: 'user',
        id: nextId('user'),
        text: input.prompt,
        // 刚发出去时先拿 base64 当预览，等会话刷新后换成服务端地址。
        attachments: (input.attachments || []).map((item) => ({
          fileName: item.fileName,
          mimeType: item.mimeType,
          kind: item.mimeType.startsWith('image/') ? 'image' : 'file',
          preview: `data:${item.mimeType};base64,${item.data}`
        }))
      })
    setItems(id, items)

    ch.localPending = true
    ch.stopped = false
    ch.error = ''
    const stopOnAbort = (): void => {
      // 换账号 reset 会先摘引用再 abort：那时不再请求服务端，避免误停新账号的运行。
      if (controllers.get(id) !== controller) return
      void stopRun(id).catch(() => undefined)
    }
    controller.signal.addEventListener('abort', stopOnAbort, { once: true })

    let end: RunEnd = { ok: false, stopped: false, error: '', title: '', summary: '' }
    try {
      await clientSocketOpened()
      if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError')
      // 选了智能体：把本机这一份的提示词、工具、技能、连接器工具随请求带过去。
      // 解析失败（包损坏、被卸载）不挡发送，由服务端按未知智能体报错。
      const localAgent = input.agentId ? await resolveLocalAgent(input.agentId) : undefined
      const res = await startRun(id, {
        content: input.content,
        agentId: input.agentId,
        clientId: session.clientId,
        modelId: input.modelId,
        attachments: input.attachments,
        toolResults: input.toolResults,
        localAgent
      })
      // 订阅帧通常先于响应到达；这里只兜底登记，避免把本机运行误判成远端。
      if (!ch.activeRunId) {
        ch.activeRunId = res.runId
        ch.localPending = false
        ch.remote = false
      }
      end = await new Promise<RunEnd>((resolve) => {
        ch.waiters.set(res.runId, { resolve, onEvent: input.onEvent })
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        end = { ok: false, stopped: true, error: '已停止', title: '', summary: '' }
        pushNote(id, '已停止')
      } else {
        end = {
          ok: false,
          stopped: false,
          error: err instanceof Error ? err.message : '发送失败',
          title: '',
          summary: ''
        }
      }
      if (!ch.activeRunId) {
        ch.localPending = false
      } else if (!ch.waiters.has(ch.activeRunId) && !ch.remote) {
        // POST 失败但订阅里冒出了运行：那是其他终端抢先发起的，改按远端跟踪。
        ch.remote = true
        if (!ch.release) ch.release = retainClientSocket(session.clientId, () => undefined)
        ch.chain = ch.chain.then(() => hydrateRemoteRun(ch)).catch(() => undefined)
      }
      // 不 await：等它会把输入框多锁一两秒，气泡的 id 换好了会自己渲染出编辑按钮。
      void syncUserMessageIds(id)
    } finally {
      controller.signal.removeEventListener('abort', stopOnAbort)
      controllers.delete(id)
      const release = releases.get(id)
      releases.delete(id)
      release?.()
      runStore.finish(id, end.ok ? 'done' : 'failed', end.error)
      // 正常跑完就接着发排队的那几条；停止/失败时保留队列，等用户处理。
      if (end.ok) drainQueue(id)
    }
    return { conversationId: id, ...end }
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

/** 取某个智能体的本机运行时清单；拿不到时返回 undefined，交给服务端报具体原因。 */
async function resolveLocalAgent(agentId: string): Promise<LocalAgentManifest | undefined> {
  const api = window.api?.capability
  if (!api?.resolve) return undefined
  try {
    return await api.resolve(agentId)
  } catch {
    return undefined
  }
}
