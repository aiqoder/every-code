import { watch } from 'vue'
import router from '@/router'
import { runChatOnce } from '@/api/runs'
import { createConversation, getConversation } from '@/api/conversations'
import { listModels } from '@/api/catalog'
import {
  finishScheduleRun,
  listScheduleRuns,
  listScheduleTasks,
  runScheduleNow,
  tickSchedules
} from '@/api/schedules'
import { clientSocketOpened, retainClientSocket } from '@/lib/clientSocket'
import { useActivityStore } from '@/stores/activityStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import {
  clientNextRunAt,
  resolveTicks,
  type ScheduleRunPatch,
  type ScheduleRunStatus,
  ScheduledTask,
  ScheduleRun
} from '@shared/schedule'
import { runTickStep } from './tick'

/** 一次运行的最终结果：页面据会话 ID 决定是否跳到对话页。 */
export interface ScheduleRunOutcome {
  status: Exclude<ScheduleRunStatus, 'running'>
  conversationId: number | null
  error: string
}

const listeners = new Set<() => void>()
const inflight = new Set<string>()
/** 运行中的任务对应的中止句柄。运行状态以服务端为准，这里只用于尽快停掉本机的流。 */
const controllers = new Map<string, AbortController>()
/** 每个控制器属于哪次登录身份，避免旧身份的收尾误伤同 id 的新运行。 */
const owners = new Map<string, RunToken>()
/** 由用户手动停止的任务，用来区分完成中断的原因。 */
const manualStops = new Set<string>()
let pumping = false
let queued = false
/** 最近一次拉到的任务列表，tick/run-now 返回的 run 需要靠它补齐任务信息。 */
let knownTasks: ScheduledTask[] = []

/**
 * 任务列表变化时同步给侧栏活动 store。
 * 侧栏要在每个目录下显示待办数量，但列表本来就由这里定时刷新，不再重复拉一份。
 */
function publishTasks(next: ScheduledTask[]): void {
  knownTasks = next
  useActivityStore().setTasks(next)
}

/** 一次运行发起时的登录身份。身份每切换一次就换一个序号。 */
interface RunToken {
  key: string
  seq: number
}
let identitySeq = 0
let identityKeyOf = ''

function sessionIdentity(): string {
  const session = useSessionStore()
  return `${session.apiBase}|${session.apiKey}|${session.clientId}`
}

/** 取当前身份令牌；身份变化时序号递增，切回同一账号也不会复活旧运行。 */
function identityNow(): RunToken {
  const key = sessionIdentity()
  if (key !== identityKeyOf) return bumpIdentity()
  return { key, seq: identitySeq }
}

/** 身份切换时无条件换序号：即使切回同一账号，旧运行也不再有效。 */
function bumpIdentity(): RunToken {
  identityKeyOf = sessionIdentity()
  identitySeq += 1
  return { key: identityKeyOf, seq: identitySeq }
}

/**
 * 旧身份发起的异步流程在每次 await 后都要确认仍然有效。
 * 同时比较 key 和 seq：身份 watcher 是同步触发的，但保险起见，
 * key 一旦变化旧运行立即失效，不等 watcher 跑完。
 */
function alive(token: RunToken): boolean {
  return token.seq === identitySeq && token.key === sessionIdentity()
}

export function onScheduleChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function startScheduleRunner(): () => void {
  const session = useSessionStore()
  let releaseSocket: (() => void) | null = null
  let stopped = false
  const stopLoginWatch = watch(
    () => session.loggedIn,
    (loggedIn) => {
      releaseSocket?.()
      releaseSocket = null
      if (loggedIn && !stopped) {
        releaseSocket = retainClientSocket(session.clientId, () => {})
      }
    },
    { immediate: true }
  )
  // 切换账号/服务器时，上一个身份的任务和待执行运行都不能留在这里。
  // flush: 'sync' 让身份序号在 key 变化的同一 tick 内就递增，不留微任务窗口。
  const stopIdentityWatch = watch(
    () => [session.apiBase, session.apiKey],
    () => {
      bumpIdentity()
      for (const controller of controllers.values()) controller.abort()
      publishTasks([])
      pendingRuns.clear()
      chatOwnedTasks.clear()
      manualStops.clear()
      inflight.clear()
      controllers.clear()
      owners.clear()
      emitChanged()
    },
    { flush: 'sync' }
  )
  void refreshTasks()
  const timer = window.setInterval(() => {
    void pump()
  }, 15_000)
  return () => {
    stopped = true
    window.clearInterval(timer)
    // 卸载时停掉 watcher，避免页面反复挂载后累积重复的身份切换处理。
    stopLoginWatch()
    stopIdentityWatch()
    releaseSocket?.()
    releaseSocket = null
  }
}

/** 拉取任务列表，供页面与 tick 补齐任务信息使用。返回本次身份下的最新列表。 */
export async function refreshTasks(): Promise<ScheduledTask[]> {
  const session = useSessionStore()
  if (!session.loggedIn) {
    publishTasks([])
    return []
  }
  const token = identityNow()
  const tasks = await listScheduleTasks().catch(() => null)
  // 换账号后旧请求返回，不能覆盖新身份的任务列表。
  if (!alive(token)) return []
  if (tasks) publishTasks(tasks)
  emitChanged()
  return knownTasks
}

/** 手动运行交给对话页继续：会话与运行记录已经建好，流式内容由对话页接收。 */
export interface ManualRun {
  task: ScheduledTask
  run: ScheduleRun
  conversationId: number
  /** 发起时的登录身份，切账号后旧运行不能再写服务端。 */
  owner: RunToken
}

/** 对话页接手后的手动运行：带上可中止的句柄，页面停止时直接用它。 */
export interface ChatRun extends ManualRun {
  controller: AbortController
}

/** 已启动、等待对话页接手的手动运行。按运行记录 id 存放。 */
const pendingRuns = new Map<string, ManualRun>()
/** 已交给对话页驱动的手动任务，停止时由对话页结算运行记录。 */
const chatOwnedTasks = new Set<string>()

/**
 * 手动运行的第一步：建好会话与运行记录后立刻返回，让页面跳到对话页。
 * 流式执行由对话页发起，用户能实时看到交互过程，而不是盯着按钮转圈。
 */
export async function beginScheduledRun(task: ScheduledTask): Promise<ManualRun> {
  if (inflight.has(task.id)) throw new Error('任务正在运行')
  const session = useSessionStore()
  if (!session.loggedIn) throw new Error('未登录，无法执行定时任务')
  const token = identityNow()
  begin(task.id, token)
  emitChanged()
  try {
    const modelId = await resolveModel(task.modelId)
    ensureAlive(token, task.id)
    if (!modelId) throw new Error('没有可用的模型')
    const workspace = await resolveWorkspace(task)
    ensureAlive(token, task.id)
    if (!workspace) throw new Error('未选择执行目录')
    const conversation = await createConversation({
      modelId,
      clientId: session.clientId,
      title: task.name.slice(0, 24),
      workspace,
      // 未分组任务按 0 落到未分配，和未分组对话保持一致。
      workspaceId: task.workspaceId ?? 0
    })
    ensureAlive(token, task.id)
    const started = await runScheduleNow(task)
    ensureAlive(token, task.id)
    // 同一任务若还有没被接手的手动运行，丢弃旧记录，避免刷新后重复执行。
    for (const [id, item] of pendingRuns) {
      if (item.task.id === task.id) pendingRuns.delete(id)
    }
    const manual: ManualRun = {
      task,
      run: started.run,
      conversationId: conversation.id,
      owner: token
    }
    pendingRuns.set(started.run.id, manual)
    // 对话页正常会立刻接手；万一导航失败，超时后释放占用，避免任务一直卡在运行中。
    window.setTimeout(() => {
      if (!pendingRuns.delete(started.run.id)) return
      // 换账号后旧身份的收尾不写服务端，也不能动新身份里同 id 的运行。
      if (alive(token)) {
        void finishScheduleRun(started.run.id, {
          status: 'failed',
          error: '没有打开对话页',
          conversationId: conversation.id
        }).catch(() => undefined)
      }
      end(task.id, token)
      emitChanged()
    }, 30_000)
    return manual
  } catch (err) {
    end(task.id, token)
    emitChanged()
    throw err
  }
}

/** 旧身份在 await 期间被换掉时立即放弃，不再继续创建会话或运行记录。 */
function ensureAlive(token: RunToken, taskId: string): void {
  if (alive(token)) return
  end(taskId, token)
  throw new Error('账号已变更，本次运行已取消')
}

/** 对话页按运行记录 id 取走待执行的手动运行，取过即删，刷新不会重放。 */
export function takePendingRun(runId: string): ChatRun | null {
  const found = pendingRuns.get(runId)
  if (!found) return null
  pendingRuns.delete(runId)
  chatOwnedTasks.add(found.task.id)
  return { ...found, controller: controllers.get(found.task.id) || new AbortController() }
}

/**
 * 对话页执行完手动运行后结算运行记录，并解除运行中的占用。
 * 换账号后旧身份的结算不写服务端，也不清理新身份的同 id 运行。
 */
export async function finishScheduledRun(
  manual: ManualRun,
  outcome: { status: Exclude<ScheduleRunStatus, 'running'>; summary?: string; error?: string }
): Promise<void> {
  // 身份已经变了：这次运行属于旧账号，任何写入都会落到新账号上。
  if (!alive(manual.owner)) return
  try {
    await finishScheduleRun(manual.run.id, {
      status: outcome.status,
      summary: outcome.summary || '',
      error: outcome.error || '',
      conversationId: manual.conversationId
    })
  } catch {
    // 结算失败不影响对话页展示，下次刷新会重新从服务端读到运行记录。
  } finally {
    end(manual.task.id, manual.owner)
    emitChanged()
  }
}

/**
 * 手动停止正在运行的任务。
 * 运行状态以服务端为准：把服务端仍在 running 的运行记录结束掉；
 * 本机若正好在跑，顺带中止 SSE 流让它尽快退出。
 */
export async function stopScheduledTask(taskId: string, runId?: string): Promise<boolean> {
  // 即便控制器还在，也要确认它属于当前身份，否则可能是新账号同名任务的运行。
  const owner = owners.get(taskId)
  const sameOwner = Boolean(owner && alive(owner))
  const controller = sameOwner ? controllers.get(taskId) : undefined
  if (controller && !controller.signal.aborted) {
    manualStops.add(taskId)
    controller.abort()
  }
  // 手动运行已交给对话页：由对话页在流中断后结算运行记录，这里不再重复写入。
  if (chatOwnedTasks.has(taskId)) return Boolean(controller)
  const target = runId || (await findActiveRun(taskId))
  if (!target) return false
  await finishScheduleRun(target, { status: 'failed', error: '已手动停止' }).catch(() => undefined)
  emitChanged()
  return true
}

/** 从服务端运行记录里找到该任务仍在 running 的一条。 */
async function findActiveRun(taskId: string): Promise<string | null> {
  const runs = await listScheduleRuns().catch(() => [])
  const active = runs.find((item) => item.taskId === taskId && item.status === 'running')
  return active ? active.id : null
}

function begin(taskId: string, token: RunToken): void {
  inflight.add(taskId)
  controllers.set(taskId, new AbortController())
  owners.set(taskId, token)
}

/** 只清理属于同一次运行身份的状态，避免旧身份收尾误删新身份的同 id 运行。 */
function end(taskId: string, token?: RunToken): void {
  if (token) {
    const owner = owners.get(taskId)
    // 状态已经被身份切换清空，或已被新身份接管：旧身份不能再动它。
    if (!owner || owner.seq !== token.seq || owner.key !== token.key) return
  }
  inflight.delete(taskId)
  controllers.delete(taskId)
  owners.delete(taskId)
  manualStops.delete(taskId)
  chatOwnedTasks.delete(taskId)
}

async function pump(): Promise<void> {
  const session = useSessionStore()
  if (!session.loggedIn) return
  if (pumping) {
    queued = true
    return
  }
  pumping = true
  try {
    do {
      queued = false
      const token = identityNow()
      // 每次 tick 都先刷新任务：任务可能刚在页面上新建或改过提示词，
      // 用旧缓存会把服务端刚领取的运行落到旧提示词上。
      const result = await runTickStep({
        alive: () => alive(token),
        refresh: refreshTasks,
        tick: (tasks) => tickSchedules(session.clientId, tasks),
        // 刷新后重新对齐未知运行；仍然找不到的交给 endUnknown 结束。
        alignMissing: async (missing) => resolveTicks(missing, await refreshTasks()),
        endUnknown: async (run) => {
          // 刷新后仍找不到任务：结束成失败，不让运行一直停在 running。
          await finishScheduleRun(run.id, {
            status: 'failed',
            error: '任务已不存在，本次运行已结束'
          }).catch(() => undefined)
        }
      })
      // tick 期间换了账号：这批结果属于旧账号，直接丢弃。
      if (result.aborted || !alive(token)) continue
      if (result.fires.length > 0) emitChanged()
      for (const item of result.fires) {
        if (!alive(token)) break
        if (inflight.has(item.task.id)) continue
        begin(item.task.id, token)
        try {
          await execute(item.task, item.run, token)
        } finally {
          end(item.task.id, token)
          emitChanged()
        }
      }
    } while (queued)
  } catch {
    // 下一轮再试。页面打开时会重新读取状态。
  } finally {
    pumping = false
  }
}

async function execute(
  task: ScheduledTask,
  run: ScheduleRun,
  token: RunToken
): Promise<ScheduleRunOutcome> {
  const session = useSessionStore()
  const controller = controllers.get(task.id) || new AbortController()
  let conversationId: number | null = null
  let settled = false
  let asked = false
  /** 已结算的结果，返回给手动运行的调用方决定是否跳转。 */
  let outcome: ScheduleRunOutcome | null = null
  const settle = async (patch: ScheduleRunPatch): Promise<ScheduleRunOutcome> => {
    if (settled && outcome) return outcome
    settled = true
    const result: ScheduleRunOutcome = {
      status: patch.status,
      conversationId: conversationId,
      error: patch.error || ''
    }
    outcome = result
    // 换账号后旧身份的结算不写服务端，避免改到新账号同 id 的运行。
    if (!alive(token)) return result
    // 计划触发的运行结束后推进下一次执行时间；算不出就显式传 '' 清空，
    // 避免服务端按自己的时区补算出一个客户端不会执行的时刻。
    // 手动运行不传（undefined），保持原有计划。
    const nextRunAt =
      run.trigger === 'schedule'
        ? task.enabled && task.kind === 'scheduled'
          ? clientNextRunAt(task.rule, task.anchorDate)
          : ''
        : undefined
    await finishScheduleRun(run.id, patch, nextRunAt).catch(() => undefined)
    return result
  }
  try {
    if (!session.loggedIn) throw new Error('未登录，无法执行定时任务')
    const modelId = await resolveModel(task.modelId)
    ensureAlive(token, task.id)
    if (!modelId) throw new Error('没有可用的模型')
    const workspace = await resolveWorkspace(task)
    ensureAlive(token, task.id)
    if (!workspace) throw new Error('未选择执行目录')
    const conversation = await createConversation({
      modelId,
      clientId: session.clientId,
      title: task.name.slice(0, 24),
      workspace,
      // 未分组任务按 0 落到未分配，和未分组对话保持一致。
      workspaceId: task.workspaceId ?? 0
    })
    ensureAlive(token, task.id)
    conversationId = conversation.id
    await waitForSocket()
    ensureAlive(token, task.id)
    // 准备期间可能被手动停止，连上事件通道后再确认一次。
    if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError')
    let summary = ''
    let failedText = ''
    await runChatOnce(
      conversation.id,
      {
        content: task.prompt,
        agentId: task.agentId,
        clientId: session.clientId,
        modelId
      },
      (event) => {
        if (!alive(token)) return
        if (event.type === 'text_delta' && event.text) summary += event.text
        if (event.type === 'error') failedText = event.error || event.text || '执行失败'
        if (event.type === 'ask_question') {
          asked = true
          controller.abort()
        }
      },
      controller.signal
    )
    if (!alive(token)) return await settle({ status: 'failed', error: '账号已变更' })
    if (failedText) throw new Error(failedText)
    const detail = await getConversation(conversation.id).catch(() => null)
    if (!alive(token)) return await settle({ status: 'failed', error: '账号已变更' })
    const last = detail?.messages
      ? [...detail.messages].reverse().find((item) => item.role === 'assistant' && item.content)
      : undefined
    const text = (last?.content || summary).trim()
    notify(task, text.slice(0, 80) || '任务已完成')
    return await settle({
      status: 'success',
      conversationId,
      summary: text || '任务已完成',
      error: ''
    })
  } catch (err) {
    // 换账号导致的失败属于旧身份，不再提示、不再写服务端。
    if (!alive(token)) return { status: 'failed', conversationId, error: '账号已变更' }
    if (asked) {
      notify(task, '有问题需要你确认')
      return await settle({
        status: 'waiting',
        conversationId,
        summary: '任务里有需要确认的问题',
        error: ''
      })
    }
    const message = err instanceof Error ? err.message : '执行失败'
    if (err instanceof DOMException && err.name === 'AbortError') {
      const stopped = manualStops.has(task.id)
      // 手动停止是用户自己的动作，不再弹通知。
      if (!stopped) notify(task, '执行中断')
      return await settle({
        status: 'failed',
        conversationId,
        summary: '',
        error: stopped ? '已手动停止' : '执行中断'
      })
    }
    notify(task, message)
    return await settle({ status: 'failed', conversationId, summary: '', error: message })
  } finally {
    // 旧身份不再刷新任务列表，新身份会自己拉。
    if (alive(token)) void refreshTasks()
  }
}

async function waitForSocket(): Promise<void> {
  await clientSocketOpened()
}

async function resolveModel(modelId: number | null): Promise<number | null> {
  if (modelId) return modelId
  const stored = Number(localStorage.getItem('everycode.modelId'))
  if (Number.isInteger(stored) && stored > 0) return stored
  const models = await listModels().catch(() => [])
  return models[0]?.id ?? null
}

/**
 * 任务实际执行目录：任务自己记录过目录就用它；旧任务没记录时按作用域取当前目录：
 * 分组取该分组当前目录，未分组（0）取未分组当前目录。
 * 只有完全不归属的旧任务才退回本机当前目录。这里只读取，不切换全局工作目录，
 * 避免后台任务互相干扰。
 */
async function resolveWorkspace(task: ScheduledTask): Promise<string> {
  const picked = task.workspace.trim()
  if (picked) return picked
  const spaces = useWorkspaceStore()
  const scope = task.workspaceId ?? 0
  if (scope > 0) return spaces.currentDirectory(scope)
  const ungrouped = spaces.ungroupedCurrentDirectory()
  if (ungrouped) return ungrouped
  if (!window.api?.loop) return ''
  return (await window.api.loop.getWorkspace().catch(() => '')) || ''
}

function notify(task: ScheduledTask, body: string): void {
  if (typeof Notification === 'undefined') return
  const note = new Notification(`定时任务：${task.name}`, { body })
  note.onclick = () => {
    window.focus()
    const workspaceId = task.workspaceId ?? 0
    // 任务已并入对话页的任务页签：直接落到对话页并带上切页签 / 选中任务的参数。
    void router.push({
      name: 'chat',
      query: {
        tab: 'schedules',
        task: task.id,
        ...(workspaceId > 0 ? { workspaceId: String(workspaceId) } : { ungrouped: '1' })
      }
    })
  }
}

function emitChanged(): void {
  for (const listener of listeners) listener()
}
