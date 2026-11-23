<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type CSSProperties } from 'vue'
import { onClickOutside } from '@vueuse/core'
import TerminalPanel from './TerminalPanel.vue'
import type { TerminalSessionInfo } from '../../../../shared/terminal'

/**
 * 终端弹窗：挂在「待办」图标正下方的锚定浮层，内部是页签式的多个 shell。
 *
 * 位置不写死在 CSS 里：图标在右侧工具条上，不同窗口宽度下它离右边界的距离
 * 不一样，所以每次打开都按 anchor 的矩形算一遍——底边对齐图标底边、
 * 右边缘与图标右边缘对齐，宽度不够时向左展开并夹在窗口内。
 *
 * 页签 = 主进程里的一个 pty，全部常驻：收起弹窗、切走视图都不杀进程，
 * 重新打开时靠 create/attach 返回的 replay 接上历史输出。只有关页签、点「结束」
 * 或退出应用才会真的杀掉对应进程。
 *
 * 顶栏可以拖动：拖过一次后窗口就跟着用户走（`pos` 非空时不再自动贴锚点），
 * 双击顶栏回到「贴住待办图标」的默认位置。
 */
const props = defineProps<{
  show: boolean
  /** 锚点元素：待办按钮 */
  anchor: HTMLElement | null
  cwd?: string
  /** 工作目录的展示名，比如「文档/every-code」 */
  dirLabel?: string
  /** 从后台小坞点进来时指定要展开的会话 id */
  openSessionId?: string
}>()

const emit = defineEmits<{ 'update:show': [value: boolean] }>()

const pop = ref<HTMLElement | null>(null)
/** onClickOutside 要的是 ref，props.anchor 是普通属性，包一层。 */
const anchorRef = computed(() => props.anchor)
const style = ref<CSSProperties>({})
/** 用户拖过的位置；为空表示还贴着锚点自动定位。 */
const pos = ref<{ left: number; top: number } | null>(null)
let dragging = false
let dragStartX = 0
let dragStartY = 0
let dragStartLeft = 0
let dragStartTop = 0
let dragWidth = 0
/** 打开过一次就一直挂着：xterm 实例和滚动缓冲都留在内存里，收起再展开是瞬时的。 */
const everOpened = ref(false)

const tabs = ref<TerminalSessionInfo[]>([])
const activeId = ref('')
const tabError = ref('')
/** 页签对应的面板实例，清屏 / 聚焦 / 重算列数都作用在当前页签上。 */
const panels = new Map<string, InstanceType<typeof TerminalPanel>>()

const WIDTH = 760
const MAX_HEIGHT = 460
const MIN_HEIGHT = 240
const GAP = 8
const MARGIN = 12

const cwdText = computed(() => props.dirLabel || props.cwd || 'home')
const activeTab = computed(() => tabs.value.find((tab) => tab.id === activeId.value) || null)

function clampPos(left: number, top: number): { left: number; top: number } {
  // 至少留 160px 在窗口里，免得拖丢之后找不回来。
  const minLeft = Math.min(8, 160 - dragWidth)
  const maxLeft = Math.max(minLeft, window.innerWidth - 160)
  const minTop = 8
  const maxTop = Math.max(minTop, window.innerHeight - 48)
  return {
    left: Math.min(Math.max(left, minLeft), maxLeft),
    top: Math.min(Math.max(top, minTop), maxTop)
  }
}

function applyPos(): void {
  if (!pos.value) return
  style.value = {
    ...style.value,
    left: `${Math.round(pos.value.left)}px`,
    top: `${Math.round(pos.value.top)}px`
  }
}

function onDragStart(event: PointerEvent): void {
  if (event.button !== 0) return
  const target = event.target as HTMLElement | null
  // 顶栏上的按钮不参与拖动
  if (target?.closest('button')) return
  const node = pop.value
  if (!node) return
  const rect = node.getBoundingClientRect()
  dragging = true
  dragWidth = rect.width
  dragStartX = event.clientX
  dragStartY = event.clientY
  dragStartLeft = rect.left
  dragStartTop = rect.top
  pos.value = { left: rect.left, top: rect.top }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragEnd)
  event.preventDefault()
}

function onDragMove(event: PointerEvent): void {
  if (!dragging) return
  pos.value = clampPos(
    dragStartLeft + (event.clientX - dragStartX),
    dragStartTop + (event.clientY - dragStartY)
  )
  applyPos()
}

function onDragEnd(): void {
  if (!dragging) return
  dragging = false
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragEnd)
}

/** 双击顶栏：忘掉拖动位置，回到「贴住待办图标」的默认落点。 */
function resetPos(): void {
  pos.value = null
  place()
}

function place(): void {
  // 用户拖过就保持原位，窗口缩放只做一次收边。
  if (pos.value) {
    pos.value = clampPos(pos.value.left, pos.value.top)
    applyPos()
    return
  }
  const anchor = props.anchor
  if (!anchor) return
  const rect = anchor.getBoundingClientRect()
  const width = Math.min(WIDTH, window.innerWidth - MARGIN * 2)
  const spaceBelow = window.innerHeight - rect.bottom - GAP - MARGIN
  const height = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, spaceBelow))
  // 右边缘贴住图标右边缘，宽度超出去就往左长。
  const left = Math.max(MARGIN, Math.min(rect.right - width, window.innerWidth - width - MARGIN))
  style.value = {
    position: 'fixed',
    top: `${Math.round(rect.bottom + GAP)}px`,
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    height: `${Math.round(height)}px`,
    zIndex: 4200
  }
}

function close(): void {
  emit('update:show', false)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.show) return
  event.preventDefault()
  event.stopPropagation()
  close()
}

function bind(): void {
  window.addEventListener('resize', place)
  window.addEventListener('scroll', place, true)
  window.addEventListener('keydown', onKeydown, true)
}

function unbind(): void {
  onDragEnd()
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', place, true)
  window.removeEventListener('keydown', onKeydown, true)
}

function setPanelRef(id: string, instance: unknown): void {
  if (instance) panels.set(id, instance as InstanceType<typeof TerminalPanel>)
  else panels.delete(id)
}

function focusActive(): void {
  panels.get(activeId.value)?.focus()
}

function activate(id: string): void {
  if (activeId.value === id) {
    focusActive()
    return
  }
  activeId.value = id
  // 切换页签后要按当前容器尺寸重算列数，再交还焦点。
  void nextTick(() => panels.get(id)?.refit())
}

/** 同一窗口里的会话可能被主进程淘汰或自己退出，拿到最新列表后把消失的页签摘掉。 */
async function prune(): Promise<void> {
  const api = window.api?.terminal
  if (!api) return
  const live = await api.list().catch(() => [])
  tabs.value = tabs.value.filter((tab) => live.some((item) => item.id === tab.id))
  if (tabs.value.length && !tabs.value.some((tab) => tab.id === activeId.value)) {
    activeId.value = tabs.value[tabs.value.length - 1].id
  }
}

async function newTab(): Promise<void> {
  const api = window.api?.terminal
  if (!api) {
    tabError.value = '当前环境没有终端能力（preload 未暴露 terminal）'
    return
  }
  tabError.value = ''
  try {
    const availability = await api.availability().catch(() => null)
    if (!availability?.available) {
      tabError.value = availability?.reason || '当前环境不支持终端'
      return
    }
    const { info } = await api.create({ cwd: props.cwd || undefined })
    // 主进程有上限（默认 6 个），刚建就可能把最老的挤掉，先对齐一次列表。
    await prune()
    tabs.value = [...tabs.value, info]
    activeId.value = info.id
    await nextTick()
    panels.get(info.id)?.refit()
  } catch (err) {
    tabError.value = err instanceof Error ? err.message : String(err)
  }
}

async function closeTab(id: string): Promise<void> {
  const index = tabs.value.findIndex((tab) => tab.id === id)
  if (index < 0) return
  tabs.value = tabs.value.filter((tab) => tab.id !== id)
  panels.delete(id)
  await window.api?.terminal.kill(id).catch(() => undefined)
  if (tabs.value.length === 0) {
    await newTab()
    return
  }
  if (activeId.value === id) {
    const next = tabs.value[Math.min(index, tabs.value.length - 1)]
    activate(next.id)
  }
}

/** 重开 = 关掉当前页签再起一个新的（相当于结束这个 shell 再换一个干净的）。 */
async function restartActive(): Promise<void> {
  const current = activeTab.value
  if (!current) {
    await newTab()
    return
  }
  await closeTab(current.id)
}

/** 展开弹窗/收到指定会话时，把焦点对到那个页签上（会话刚好没了就退回默认页签）。 */
async function activateRequested(): Promise<void> {
  const id = props.openSessionId
  if (!id) return
  const tab = tabs.value.find((item) => item.id === id)
  if (!tab) return
  activeId.value = id
  await nextTick()
  panels.get(id)?.refit()
}

async function recover(): Promise<void> {
  const api = window.api?.terminal
  if (!api) {
    tabError.value = '当前环境没有终端能力（preload 未暴露 terminal）'
    return
  }
  const live = await api.list().catch(() => [])
  const mine = live.filter((info) => info.cwd === (props.cwd || live[0]?.cwd))
  tabs.value = mine
  if (mine.length) {
    activeId.value = mine[mine.length - 1].id
    await nextTick()
    panels.get(activeId.value)?.refit()
    return
  }
  await newTab()
}

// 换目录：旧目录的 shell 继续常驻，这里换成新目录的页签集合。
function resetTabs(): void {
  tabs.value = []
  activeId.value = ''
  panels.clear()
  tabError.value = ''
}

watch(
  () => props.show,
  async (open) => {
    if (!open) {
      unbind()
      return
    }
    everOpened.value = true
    place()
    await nextTick()
    place()
    bind()
    await nextTick()
    if (tabs.value.length === 0) {
      await recover()
    } else {
      await prune()
      if (tabs.value.length === 0) await recover()
      panels.get(activeId.value)?.refit()
    }
    await activateRequested()
  },
  { flush: 'post' }
)

watch(
  () => props.cwd,
  () => {
    // 目录变了就重来一遍页签（主进程里的旧会话不受影响，回到旧目录还能重新接上）。
    resetTabs()
    if (props.show) void recover()
  }
)

watch(
  () => props.openSessionId,
  () => {
    if (props.show) void activateRequested()
  }
)

watch(
  () => props.anchor,
  () => {
    if (props.show) place()
  }
)

onClickOutside(
  pop,
  () => {
    if (props.show) close()
  },
  { ignore: [anchorRef] }
)

onBeforeUnmount(unbind)
</script>

<template>
  <Teleport v-if="everOpened" to="body">
    <div
      v-show="show"
      ref="pop"
      class="terminal-pop ec-stage flex flex-col overflow-hidden"
      :style="style"
      role="dialog"
      aria-label="终端"
      @click.stop
    >
      <header
        class="terminal-pop__head flex h-9 shrink-0 items-center gap-2 px-2.5"
        title="拖动可以移动终端窗口，双击回到默认位置"
        @pointerdown="onDragStart"
        @dblclick="resetPos"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          class="text-[var(--ec-fg-muted)]"
        >
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M7 9l3 3-3 3M13 15h4" />
        </svg>
        <span class="text-xs font-semibold text-[var(--ec-fg)]">终端</span>
        <span class="min-w-0 flex-1 truncate text-[11px] text-[var(--ec-fg-muted)]" :title="cwd">
          {{ cwdText }}
        </span>
        <button
          type="button"
          class="terminal-pop__action"
          title="清屏"
          @click="panels.get(activeId)?.clear()"
        >
          清屏
        </button>
        <button
          type="button"
          class="terminal-pop__action"
          title="重开当前页签（结束这个 shell 再起一个）"
          @click="restartActive"
        >
          重开
        </button>
        <button
          type="button"
          class="terminal-pop__action"
          :disabled="!activeTab"
          title="结束当前页签的 shell（进程会被杀掉）"
          @click="activeTab && closeTab(activeTab.id)"
        >
          结束
        </button>
        <button
          type="button"
          class="terminal-pop__action terminal-pop__action--icon"
          title="收起（Esc）；所有 shell 继续在后台运行"
          aria-label="收起终端"
          @click="close"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M6 6l12 12M18 6l-12 12" />
          </svg>
        </button>
      </header>

      <div class="terminal-pop__tabs flex shrink-0 items-center gap-1 overflow-x-auto px-1.5 pb-1">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          class="terminal-tab"
          :class="{ 'terminal-tab--active': tab.id === activeId }"
          :title="tab.cwd"
          @click="activate(tab.id)"
        >
          <span class="truncate">{{ tab.title }}</span>
          <span
            class="terminal-tab__close"
            role="button"
            tabindex="-1"
            title="关闭这个页签（结束对应进程）"
            @click.stop="closeTab(tab.id)"
          >
            ×
          </span>
        </button>
        <button
          type="button"
          class="terminal-tab terminal-tab--add"
          title="新建页签（同一个目录再开一个 shell）"
          aria-label="新建页签"
          @click="newTab"
        >
          +
        </button>
      </div>

      <div class="terminal-pop__body min-h-0 flex-1 overflow-hidden" style="position: relative">
        <TerminalPanel
          v-for="tab in tabs"
          :key="tab.id"
          :ref="(el) => setPanelRef(tab.id, el)"
          :session-id="tab.id"
          :cwd="tab.cwd"
          :style="{
            position: 'absolute',
            top: '0px',
            left: '0px',
            right: '0px',
            bottom: '0px',
            visibility: tab.id === activeId ? 'visible' : 'hidden'
          }"
          @ready="focusActive"
          @exit="() => void prune()"
        />
        <div
          v-if="tabError"
          class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center"
        >
          <p class="text-sm text-[var(--ec-danger)]">终端不可用</p>
          <p class="max-w-[460px] text-xs leading-relaxed text-[var(--ec-fg-muted)]">
            {{ tabError }}
          </p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.terminal-pop {
  box-sizing: border-box;
  border: 1px solid var(--ec-border);
  border-radius: 10px;
  background: var(--ec-canvas);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.38);
}

.terminal-pop__head {
  border-bottom: 1px solid var(--ec-border);
  background: var(--ec-canvas-subtle);
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.terminal-pop__tabs {
  border-bottom: 1px solid var(--ec-border);
  background: var(--ec-canvas-subtle);
  scrollbar-width: thin;
}

.terminal-tab {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  max-width: 160px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  padding: 3px 6px;
  font-size: 11px;
  color: var(--ec-fg-muted);
  cursor: pointer;
}

.terminal-tab:hover {
  background: var(--ec-canvas-inset);
  color: var(--ec-fg);
}

.terminal-tab--active {
  border-color: var(--ec-border);
  background: var(--ec-canvas);
  color: var(--ec-fg);
}

.terminal-tab__close {
  border-radius: 4px;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
  color: var(--ec-fg-muted);
}

.terminal-tab__close:hover {
  background: var(--ec-canvas-inset);
  color: var(--ec-fg);
}

.terminal-tab--add {
  justify-content: center;
  width: 22px;
  padding: 3px 0;
  font-size: 13px;
}

.terminal-pop__body {
  padding: 6px 4px 4px;
}

.terminal-pop__action {
  flex-shrink: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  padding: 2px 6px;
  font-size: 11px;
  color: var(--ec-fg-muted);
  cursor: pointer;
}

.terminal-pop__action:hover {
  background: var(--ec-canvas-inset);
  color: var(--ec-fg);
}

.terminal-pop__action:disabled {
  cursor: default;
  opacity: 0.45;
}

.terminal-pop__action--icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
}
</style>
