import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref } from 'vue'
import { streamChat, type ChatEvent, type ChatToolResult } from '@/api/chat'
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
  /** 入队时选中的智能体，留空交给服务端默认项 */
  agentId: string
}

const EMPTY_QUEUE: QueuedChat[] = []

/**
 * 聊天运行中心：流式请求不再挂在 ChatView 上。
 *
 * 换空间会重挂载整个对话页，如果流跟着页面走，切项目就等于中断运行。
 * 这里把「时间轴 + 运行句柄 + socket 保活」放到全局 store：
 * - 切会话/切空间后流继续跑，回来还能看到实时过程；
 * - 会话列表用 runStore 的状态显示绿色 loading / 绿点；
 * - 跑完按目录记一条，终端/待办胶囊据此跳回对话。
 */
export const useChatRunStore = defineStore('chatRuns', () => {
  const session = useSessionStore()
  const runStore = useRunStore()

  /** 按会话缓存的时间轴。正在运行的会话由这里驱动，页面只负责渲染。 */
  const timelines = ref<Record<number, TimelineItem[]>>({})
  /** 按会话的待发送队列：一轮没跑完时后续消息先排着，跑完自动接着发。 */
  const queues = ref<Record<number, QueuedChat[]>>({})
  let queueSeq = 0
  const controllers = new Map<number, AbortController>()
  /** 运行期间自己占一份 socket 连接，页面卸载后工具帧仍能回写。 */
  const releases = new Map<number, () => void>()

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
   * 该会话正在跑就保持实时时间轴，别被一次慢请求覆盖掉。
   */
  function hydrate(id: number, items: TimelineItem[]): void {
    if (isRunning(id)) return
    setItems(id, items)
  }

  function pushNote(id: number, text: string): void {
    setItems(id, [...itemsOf(id), { kind: 'note', id: nextId('note'), text, tone: 'info' }])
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
      agentId: next.agentId
    })
  }

  function stop(id: number): void {
    // 点停止是要把这一串都停下：队列一起清掉，避免停完又自动冒出新的一轮。
    clearQueue(id)
    controllers.get(id)?.abort()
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
   * 中途停止/失败时补一次 id 对位。
   *
   * 本轮的用户气泡先按本地 id（`user-1`）入队，只有跑完成功才会整表换成 `m-<id>`；
   * catch 分支不拉会话，气泡就一直挂着本地 id，编辑按钮（依赖 `m-<数字>`）
   * 要等重新进入会话才出现。这里只改 id、不重建时间轴，流出来的正文都保留。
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
    for (const controller of controllers.values()) controller.abort()
    controllers.clear()
    for (const release of releases.values()) release()
    releases.clear()
    timelines.value = {}
    queues.value = {}
  }

  function forget(id: number): void {
    stop(id)
    clearQueue(id)
    runStore.acknowledge(id)
    const next = { ...timelines.value }
    delete next[id]
    timelines.value = next
  }

  /**
   * 跑一轮对话。返回结果而不是抛错，页面统一用它决定提示什么。
   * 运行状态、绿色 loading 和跑完的绿点都由 runStore 记录。
   */
  async function start(input: ChatRunInput): Promise<ChatRunOutcome> {
    const id = input.conversationId
    if (controllers.has(id) || isRunning(id)) {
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
    runStore.begin(id, input.workspace, controller)
    releases.set(
      id,
      retainClientSocket(session.clientId, () => undefined)
    )

    const items = [...itemsOf(id)]
    if (input.prompt) items.push({ kind: 'user', id: nextId('user'), text: input.prompt })
    setItems(id, items)

    let streamError = ''
    let stopped = false
    let title = ''
    let summary = ''
    try {
      await clientSocketOpened()
      if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError')
      await streamChat(
        id,
        {
          content: input.content,
          agentId: input.agentId,
          clientId: session.clientId,
          toolResults: input.toolResults
        },
        (event) => {
          if (event.type === 'error') streamError = event.error || event.text || '执行失败'
          input.onEvent?.(event)
          if (controller.signal.aborted) return
          setItems(id, applyChatEvent(itemsOf(id), event))
        },
        controller.signal
      )
      const detail = await getConversation(id).catch(() => null)
      if (detail) {
        setItems(id, messagesToTimeline(detail.messages))
        title = detail.title
        summary =
          [...detail.messages].reverse().find((item) => item.role === 'assistant' && item.content)
            ?.content || ''
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        stopped = true
        streamError = '已停止'
        // 中断时服务端已经落库的消息下次打开就能读到，这里只补一条提示。
        pushNote(id, '已停止')
      } else {
        streamError = err instanceof Error ? err.message : '发送失败'
      }
      // 不 await：等它会把输入框多锁一两秒，气泡的 id 换好了会自己渲染出编辑按钮。
      void syncUserMessageIds(id)
    } finally {
      controllers.delete(id)
      const release = releases.get(id)
      releases.delete(id)
      release?.()
      const ok = !stopped && !streamError
      runStore.finish(id, ok ? 'done' : 'failed', streamError)
      // 正常跑完就接着发排队的那几条；停止/失败时保留队列，等用户处理。
      if (ok) drainQueue(id)
    }
    return {
      conversationId: id,
      ok: !stopped && !streamError,
      stopped,
      error: streamError,
      title,
      summary
    }
  }

  return {
    timelines,
    itemsOf,
    setItems,
    isRunning,
    hydrate,
    queueOf,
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
