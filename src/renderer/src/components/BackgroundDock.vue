<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useTodoStore } from '@/stores/todoStore'
import { useTerminalStore } from '@/stores/terminalStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useRunStore, type RunStatus } from '@/stores/runStore'
import { useRunBoardStore } from '@/stores/runBoardStore'
import type { RunBoardItem } from '@/api/runs'
import { setPendingTodoOpen } from '@/lib/todoReminder'
import { setPendingTerminalOpen } from '@/lib/pendingTerminal'
import type { TerminalSessionInfo } from '@shared/terminal'
import { routeWorkspaceId } from '@/api/workspaces'
import { formatDue, todoTitleFromNote, type TodoItem } from '@shared/todo'

/**
 * 后台运行指示器：跨空间常驻的右下角小坞。
 *
 * 关掉终端弹窗、离开待办后，用户仍然要知道「有没有东西在后台跑」：
 * - 终端：按目录列出还活着的会话（标题 + 目录名），可以单个结束或全部结束；
 * - 待办：列出还没完成的条目（超期/今天排前面），点一条就跳到它所在空间并打开详细弹窗。
 *
 * 整块胶囊可以拖动，位置记在 localStorage，下次打开还在拖到的地方；
 * 拖动用位移阈值区分「拖」和「点」，不会误触展开面板。
 */
const terminalStore = useTerminalStore()
const todoStore = useTodoStore()
const spaces = useWorkspaceStore()
const runStore = useRunStore()
const runBoard = useRunBoardStore()
const route = useRoute()
const router = useRouter()

const expanded = ref<'terminal' | 'todo' | 'run' | null>(null)

const DOCK_POS_KEY = 'everycode.dock.pos'
const dockRef = ref<HTMLElement | null>(null)
const pos = ref<{ left: number; top: number } | null>(readSavedPos())
/** 拖动刚结束时抑制一次点击，避免松手那一下顺手把面板点开。 */
let suppressClickUntil = 0
let pending = false
let dragging = false
let startX = 0
let startY = 0
let startLeft = 0
let startTop = 0

const dockStyle = computed<CSSProperties>(() =>
  pos.value
    ? {
        position: 'fixed',
        left: `${Math.round(pos.value.left)}px`,
        top: `${Math.round(pos.value.top)}px`,
        right: 'auto',
        bottom: 'auto'
      }
    : {}
)

function readSavedPos(): { left: number; top: number } | null {
  try {
    const raw = localStorage.getItem(DOCK_POS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { left?: unknown; top?: unknown }
    if (typeof parsed.left !== 'number' || typeof parsed.top !== 'number') return null
    return { left: parsed.left, top: parsed.top }
  } catch {
    return null
  }
}

function clampDock(left: number, top: number): { left: number; top: number } {
  const node = dockRef.value
  const width = node?.offsetWidth ?? 180
  const height = node?.offsetHeight ?? 32
  const maxLeft = Math.max(8, window.innerWidth - width - 8)
  const maxTop = Math.max(8, window.innerHeight - height - 8)
  return {
    left: Math.min(Math.max(left, 8), maxLeft),
    top: Math.min(Math.max(top, 8), maxTop)
  }
}

function savePos(): void {
  if (!pos.value) return
  try {
    localStorage.setItem(DOCK_POS_KEY, JSON.stringify(pos.value))
  } catch {
    // 存不下就只保住本次会话的位置
  }
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  const node = dockRef.value
  if (!node) return
  const rect = node.getBoundingClientRect()
  pending = true
  dragging = false
  startX = event.clientX
  startY = event.clientY
  startLeft = rect.left
  startTop = rect.top
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
}

function onPointerMove(event: PointerEvent): void {
  if (!pending) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY
  // 超过 4px 才算拖动，点按仍然走 click。
  if (!dragging && Math.hypot(dx, dy) < 4) return
  dragging = true
  pos.value = clampDock(startLeft + dx, startTop + dy)
}

function onPointerUp(): void {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  if (dragging) {
    suppressClickUntil = Date.now() + 260
    savePos()
  }
  pending = false
  dragging = false
}

function onResize(): void {
  if (pos.value) pos.value = clampDock(pos.value.left, pos.value.top)
  void terminalStore.refresh()
}

const terminalCount = computed(() => terminalStore.count)
const todoCount = computed(() => todoStore.openCount)

/** 待办预览：未完成的前 6 条，按 store 的到期排序（超期、今天在前）。 */
const todoPreview = computed<TodoItem[]>(() =>
  todoStore.groups
    .flatMap((group) => group.items)
    .filter((item) => !item.done)
    .slice(0, 6)
)

const currentWorkspaceId = computed(() => routeWorkspaceId(route.query.workspaceId))

interface DockRun {
  key: string
  conversationId: number
  status: RunStatus
  startedAt: number
  finishedAt: number | null
  error: string
  workspace: string
  title: string
  /** 来自服务端看板的那一条；本机乐观提示为 null。 */
  board: RunBoardItem | null
}

/**
 * 本机刚发出去、看板还没轮询到的窗口里也要看得见，所以留一个短时的本地兜底。
 * 兜底必须有期限：本机那条 run 的 Promise 可能因为切走会话、重启而永远不结算，
 * 不能让它以「正在执行」的身份常驻，否则看板修好了胶囊还是脏的。
 */
const LOCAL_GRACE = 3 * 60 * 1000

/** 本机记录还有多久算「新鲜」：以最后一次已知动作为准，跑完的用 finishedAt。 */
function localFresh(record: {
  status: RunStatus
  startedAt: number
  finishedAt: number | null
}): boolean {
  const stamp = record.finishedAt ?? record.startedAt
  return Date.now() - stamp < LOCAL_GRACE
}

function toDockRun(item: RunBoardItem): DockRun {
  const status: RunStatus =
    item.status === 'running' ? 'running' : item.status === 'done' ? 'done' : 'failed'
  const error =
    item.status === 'stopped' ? '已停止' : item.status === 'failed' ? item.error || '执行失败' : ''
  return {
    key: `${item.conversationId}:${item.runId}`,
    conversationId: item.conversationId,
    status,
    startedAt: item.startedAt,
    finishedAt: item.finishedAt || null,
    error,
    workspace: item.workspace || '',
    title: item.title || '',
    board: item
  }
}

/**
 * 有小坞提示的会话：服务端看板说了算，正在跑的排前面。
 *
 * 看板在两分钟内保留刚结束的一轮，超过之后才消失；本机 runStore 只负责
 * 「刚发出去还没被轮询到」和「发送就失败」这两种看板看不到的短窗口。
 */
const conversationRuns = computed<DockRun[]>(() => {
  const boardRows = runBoard.runs
    .filter((item) => item.status === 'running' || !runBoard.acknowledged(item))
    .map(toDockRun)
  const seen = new Set(boardRows.map((row) => row.conversationId))
  const localRows = Object.values(runStore.runs)
    .filter((record) => !seen.has(record.conversationId))
    .filter((record) => {
      // 看板连不上时才退化成只信本机，此时正在跑的记录允许继续显示。
      if (!runBoard.online && record.status === 'running') return true
      return localFresh(record)
    })
    .map<DockRun>((record) => ({
      key: `local:${record.conversationId}`,
      conversationId: record.conversationId,
      status: record.status,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      error: record.error,
      workspace: record.workspace,
      title: '',
      board: null
    }))
  return [...boardRows, ...localRows].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'running' ? -1 : 1
    return (b.finishedAt || b.startedAt) - (a.finishedAt || a.startedAt)
  })
})

const conversationCount = computed(() => conversationRuns.value.length)
/** 面板里最多列 6 条，多了靠滚动看。 */
const conversationPreview = computed(() => conversationRuns.value.slice(0, 6))

function runLabel(record: DockRun): string {
  if (record.status === 'running') return '正在执行'
  if (record.status === 'failed') return record.error || '执行失败'
  return '已跑完'
}

function dirName(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || cwd
}

function toggle(kind: 'terminal' | 'todo' | 'run'): void {
  // 刚拖完的那一下不当作点击。
  if (Date.now() < suppressClickUntil) return
  expanded.value = expanded.value === kind ? null : kind
  if (expanded.value === 'terminal') void terminalStore.refresh()
  if (expanded.value === 'todo') void todoStore.load()
}

function dueLabel(item: TodoItem): string {
  if (item.done) return '已完成'
  return item.dueAt ? formatDue(item.dueAt) : '无截止'
}

/**
 * 目录路径 → 所属分组 id（待办和终端都用这套反查）。
 * 返回 0 表示该目录在「未分组」里，null 表示本机没有这个目录的归属。
 */
async function workspaceIdForDir(dir: string): Promise<number | null> {
  if (!dir) return null
  if (!spaces.items.length) await spaces.load().catch(() => undefined)
  const currentId = currentWorkspaceId.value
  if (currentId && spaces.directories(currentId).includes(dir)) return currentId
  const grouped = spaces.items.find((space) => spaces.directories(space.id).includes(dir))
  if (grouped) return grouped.id
  if (spaces.ungroupedDirectories().includes(dir)) return 0
  return null
}

/** 当前作用域是否已经是目标分组/未分组。 */
function isCurrentScope(targetId: number): boolean {
  return targetId === 0
    ? currentWorkspaceId.value === undefined
    : currentWorkspaceId.value === targetId
}

/** 跳到目标分组/未分组所在的对话页。 */
function gotoScope(targetId: number): void {
  const query: Record<string, string> =
    targetId === 0 ? { ungrouped: '1' } : { workspaceId: String(targetId) }
  void router.push({ name: 'chat', query })
}

/**
 * 待办的 workspace 字段存的是**目录路径**（不是分组 id），所以先反查它属于哪个分组：
 * 命中当前分组就直接在当前会话里展开，否则先跳过去，由 ChatView 挂载后取用待打开队列。
 */
async function openTodo(item: TodoItem): Promise<void> {
  if (Date.now() < suppressClickUntil) return
  expanded.value = null
  const dir = item.workspace || ''
  const targetId = await workspaceIdForDir(dir)
  if (targetId === null) return

  setPendingTodoOpen(item.id)
  if (isCurrentScope(targetId)) {
    window.dispatchEvent(new CustomEvent('everycode:open-todo', { detail: { id: item.id } }))
    return
  }
  gotoScope(targetId)
}

/** 全部结束/全部完成后自动收起面板，别留一个空壳。 */
watch([terminalCount, todoCount, conversationCount], () => {
  if (expanded.value === 'terminal' && terminalCount.value === 0) expanded.value = null
  if (expanded.value === 'todo' && todoCount.value === 0) expanded.value = null
  if (expanded.value === 'run' && conversationCount.value === 0) expanded.value = null
})

/**
 * 点小坞里的后台会话：跳到它所在的目录，并把这个会话对应的页签展开。
 * 同目录直接发事件；跨分组/跨目录先记待打开意图，跳过去后由 ChatView 接。
 */
async function openTerminal(session: TerminalSessionInfo): Promise<void> {
  if (Date.now() < suppressClickUntil) return
  expanded.value = null
  const targetId = await workspaceIdForDir(session.cwd)
  if (targetId === null) return
  // 分组下可能有多个目录，先把当前目录切到会话那一层，ChatView 进来才是对的 cwd。
  if (targetId === 0) spaces.setUngroupedCurrentDirectory(session.cwd)
  else spaces.setCurrentDirectory(targetId, session.cwd)

  const detail = { sessionId: session.id, cwd: session.cwd, workspaceId: targetId }
  if (isCurrentScope(targetId)) {
    window.dispatchEvent(new CustomEvent('everycode:open-terminal', { detail }))
    return
  }
  setPendingTerminalOpen(detail)
  gotoScope(targetId)
}

/**
 * 点小坞里的会话：跳回那次对话。
 * 目录可能属于别的项目，先把当前目录切过去，再带着 conversation 参数进对话页；
 * 在同一个项目里就只是换一条会话，不会重挂载对话页。
 */
async function openConversationRun(record: DockRun): Promise<void> {
  if (Date.now() < suppressClickUntil) return
  expanded.value = null
  const targetId = await workspaceIdForDir(record.workspace)
  if (targetId === null) return
  // 跳过去就算看过这条提示，绿点/红点顺手清掉；正在跑的保留 loading。
  if (record.status !== 'running') {
    runStore.acknowledge(record.conversationId)
    if (record.board) runBoard.acknowledge(record.board)
  }
  if (record.workspace) {
    if (targetId === 0) spaces.setUngroupedCurrentDirectory(record.workspace)
    else spaces.setCurrentDirectory(targetId, record.workspace)
  }
  const query: Record<string, string> =
    targetId === 0
      ? { ungrouped: '1', conversation: String(record.conversationId) }
      : { workspaceId: String(targetId), conversation: String(record.conversationId) }
  void router.push({ name: 'chat', query })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && expanded.value) expanded.value = null
}

function onWindowFocus(): void {
  void terminalStore.refresh()
  void runBoard.refresh()
}

onMounted(() => {
  terminalStore.init()
  void todoStore.load()
  // 胶囊状态来自服务端看板，挂载即开始轮询，切会话不受影响。
  runBoard.start()
  // store.init 里已经订阅了 changed；这里只补窗口聚焦时的一次校准。
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', onResize)
  // 恢复上次拖到的位置时先按当前窗口收一次边。
  if (pos.value) pos.value = clampDock(pos.value.left, pos.value.top)
})

onBeforeUnmount(() => {
  runBoard.stop()
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
})
</script>

<template>
  <div
    v-if="terminalCount > 0 || todoCount > 0 || conversationCount > 0"
    ref="dockRef"
    class="dock window-no-drag"
    :style="dockStyle"
    role="status"
  >
    <div v-show="expanded" class="dock__panel">
      <template v-if="expanded === 'run'">
        <header class="dock__head">
          <span>会话 · {{ conversationCount }}</span>
        </header>
        <ul class="dock__list">
          <li v-for="record in conversationPreview" :key="record.key" class="dock__row">
            <button
              type="button"
              class="dock__todo"
              :title="
                record.title
                  ? `跳回会话 ${record.conversationId}：${record.title}`
                  : `跳回会话 ${record.conversationId}`
              "
              @click="openConversationRun(record)"
            >
              <span
                class="dock__dot"
                :class="{
                  'dock__dot--run': record.status === 'running',
                  'dock__dot--fail': record.status === 'failed'
                }"
              />
              <span class="dock__title">{{ runLabel(record) }}</span>
              <span class="dock__sub" :title="record.workspace">{{
                dirName(record.workspace) || '默认目录'
              }}</span>
            </button>
          </li>
        </ul>
      </template>

      <template v-else-if="expanded === 'terminal'">
        <header class="dock__head">
          <span>后台终端 · {{ terminalCount }}</span>
          <button type="button" class="dock__link" @click="terminalStore.killAll()">
            全部结束
          </button>
        </header>
        <ul class="dock__list">
          <li v-for="session in terminalStore.sessions" :key="session.id" class="dock__row">
            <button
              type="button"
              class="dock__todo"
              :title="`打开 ${session.cwd} 的终端`"
              @click="openTerminal(session)"
            >
              <span class="dock__dot" />
              <span class="dock__title">{{ session.title }}</span>
              <span class="dock__sub" :title="session.cwd">{{ dirName(session.cwd) }}</span>
            </button>
            <button type="button" class="dock__link" @click="terminalStore.kill(session.id)">
              结束
            </button>
          </li>
        </ul>
        <p v-if="terminalStore.sessions.length === 0" class="dock__empty">没有后台终端</p>
      </template>

      <template v-else>
        <header class="dock__head">
          <span>未完成待办 · {{ todoCount }}</span>
          <button
            type="button"
            class="dock__link"
            @click="
              () => {
                if (todoPreview[0]) openTodo(todoPreview[0])
              }
            "
          >
            打开清单
          </button>
        </header>
        <ul class="dock__list">
          <li v-for="item in todoPreview" :key="item.id" class="dock__row">
            <button type="button" class="dock__todo" :title="item.note" @click="openTodo(item)">
              <span class="dock__title">{{ todoTitleFromNote(item.note) }}</span>
              <span class="dock__sub">{{ dueLabel(item) }}</span>
            </button>
          </li>
        </ul>
        <p v-if="todoPreview.length === 0" class="dock__empty">没有未完成的待办</p>
      </template>
    </div>

    <div
      class="dock__chips window-no-drag"
      title="拖动可以移动这块胶囊"
      @pointerdown="onPointerDown"
    >
      <button
        v-if="conversationCount > 0"
        type="button"
        class="dock__chip"
        :class="{ 'dock__chip--active': expanded === 'run' }"
        title="查看正在执行和刚跑完的会话"
        @click="toggle('run')"
      >
        <span class="dock__dot dock__dot--run" />
        对话 {{ conversationCount }}
      </button>
      <button
        v-if="terminalCount > 0"
        type="button"
        class="dock__chip"
        :class="{ 'dock__chip--active': expanded === 'terminal' }"
        title="查看后台终端"
        @click="toggle('terminal')"
      >
        <span class="dock__dot" />
        终端 {{ terminalCount }}
      </button>
      <button
        v-if="todoCount > 0"
        type="button"
        class="dock__chip"
        :class="{ 'dock__chip--active': expanded === 'todo' }"
        title="查看未完成待办"
        @click="toggle('todo')"
      >
        <span class="dock__dot dock__dot--todo" />
        待办 {{ todoCount }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.dock {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 3800;
  font-size: 11px;
}

.dock__chips {
  display: flex;
  gap: 6px;
  cursor: grab;
  touch-action: none;
  user-select: none;
  border: 1px solid var(--ec-border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--ec-canvas) 78%, transparent);
  padding: 3px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  backdrop-filter: blur(8px);
}

.dock__chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  padding: 3px 9px;
  color: var(--ec-fg-muted);
  cursor: pointer;
}

.dock__chip:hover,
.dock__chip--active {
  background: var(--ec-canvas-inset);
  color: var(--ec-fg);
}

.dock__panel {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  width: 300px;
  max-height: 320px;
  overflow: auto;
  border: 1px solid var(--ec-border);
  border-radius: 10px;
  background: var(--ec-canvas);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.3);
}

.dock__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--ec-border);
  background: var(--ec-canvas-subtle);
  padding: 6px 10px;
  color: var(--ec-fg);
}

.dock__list {
  margin: 0;
  padding: 4px;
  list-style: none;
}

.dock__row {
  display: flex;
  align-items: center;
  gap: 6px;
  border-radius: 6px;
  padding: 4px 6px;
}

.dock__row:hover {
  background: var(--ec-canvas-inset);
}

.dock__dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--ec-success, #3ba55d);
}

.dock__dot--todo {
  background: var(--ec-accent, #4c8dff);
}

.dock__dot--fail {
  background: var(--ec-danger, #d1242f);
  animation: none;
}

.dock__dot--run {
  background: var(--ec-success, #3ba55d);
  animation: dock-pulse 1.1s ease-in-out infinite;
}

@keyframes dock-pulse {
  0%,
  100% {
    opacity: 0.35;
    transform: scale(0.8);
  }
  50% {
    opacity: 1;
    transform: scale(1);
  }
}

.dock__title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--ec-fg);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dock__sub {
  flex-shrink: 0;
  color: var(--ec-fg-muted);
}

.dock__todo {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  padding: 0;
  color: inherit;
  cursor: pointer;
  text-align: left;
}

.dock__link {
  flex-shrink: 0;
  border: 0;
  background: transparent;
  padding: 0 2px;
  color: var(--ec-fg-muted);
  cursor: pointer;
}

.dock__link:hover {
  color: var(--ec-fg);
}

.dock__empty {
  padding: 10px;
  color: var(--ec-fg-muted);
  text-align: center;
}
</style>
