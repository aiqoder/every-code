<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ArrowLeftIcon from '@/components/icons/ArrowLeftIcon.vue'
import ArrowRightIcon from '@/components/icons/ArrowRightIcon.vue'
import RefreshCwIcon from '@/components/icons/RefreshCwIcon.vue'
import XIcon from '@/components/icons/XIcon.vue'
import type { BrowserTabInfo } from '@shared/browser'

/** 面板搬家（停靠 ↔ 独立窗口）后让页面重新上报矩形的事件名。 */
const RESYNC_EVENT = 'everycode:browser-resync'

/**
 * 浏览器标签页。真正的网页在主进程的 WebContentsView 里（叠在渲染层之上），
 * 这里只有地址栏和一坨占位 div：每次尺寸/显隐变化都把占位 div 的矩形报给主进程，
 * 它再把 view 摆到同样的位置。CSS 挡不住 view，所以「该不该显示」由这里算清楚：
 *
 *   visible = 没被挂起 && 面板展开 && 本人是激活标签 && 占位 div 尺寸非零
 *
 * 浮层（加号菜单、编辑器浮窗、任何对话框）出现时 suspended 会变 true，
 * 必须立刻 visible:false，否则 view 会盖在浮层上面。切到别的应用时由主进程
 * 上报窗口失焦；注意不能用渲染层的 window blur 判断——用户点进网页时页面焦点
 * 会从渲染层挪到 view 的 webContents，同样触发 blur，但窗口并没有失焦。
 */
const props = defineProps<{
  /** 主进程里这个标签的 id */
  tabId: string
  /** 分组后是否处于激活且可见 */
  active: boolean
  /** 外部要求挂起：面板折叠 / 浮层打开 / 失焦等 */
  suspended: boolean
  /** 初始地址（持久化恢复用） */
  initialUrl?: string
}>()

const emit = defineEmits<{ 'update:url': [url: string] }>()

const api = window.api?.browser
const info = ref<BrowserTabInfo | null>(null)
const address = ref('')
/** 地址栏聚焦时不要被主进程推来的 URL 覆盖掉用户正在输入的内容。 */
const editing = ref(false)
const placeholder = ref<HTMLElement | null>(null)
const addressInput = ref<HTMLInputElement | null>(null)

let offChanged: (() => void) | null = null
let offWindowFocus: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null
let raf = 0
let disposed = false
/** 上一次报上去的状态，没变就不发，避免每个 ResizeObserver 回调都打一趟 IPC。 */
let lastKey = ''

/** 宿主窗口是否持有系统焦点：由主进程上报，点进网页时不会被误判成失焦。 */
const appFocused = ref(true)

const url = computed(() => info.value?.url || props.initialUrl || '')
const loading = computed(() => info.value?.loading ?? false)
const canGoBack = computed(() => info.value?.canGoBack ?? false)
const canGoForward = computed(() => info.value?.canGoForward ?? false)

/** 该不该让主进程显示 view。任何一项不满足都隐藏。 */
const shouldShow = computed(() => props.active && !props.suspended && appFocused.value)

function syncAddress(): void {
  if (editing.value) return
  address.value = url.value
  emit('update:url', url.value)
}

function apply(infoNext: BrowserTabInfo): void {
  info.value = infoNext
  syncAddress()
  scheduleSync()
}

/** 把占位 div 的当前矩形 + 显隐合起来发给主进程。 */
function flushBounds(): void {
  if (disposed) return
  const node = placeholder.value
  if (!node) return
  const rect = node.getBoundingClientRect()
  const width = Math.round(rect.width)
  const height = Math.round(rect.height)
  // 尺寸为 0 或不该显示时一律隐藏（尺寸为 0 时主进程也会兜底隐藏）
  const visible = shouldShow.value && width > 0 && height > 0
  const key = `${Math.round(rect.left)}:${Math.round(rect.top)}:${width}:${height}:${visible}`
  if (key === lastKey) return
  lastKey = key
  api?.setBounds(props.tabId, {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width,
    height,
    visible
  })
}

/** 同一帧内只算一次：窗口缩放时 ResizeObserver 会连着触发很多次。 */
function scheduleSync(): void {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    flushBounds()
  })
}

function hide(): void {
  if (disposed) return
  lastKey = ''
  api?.setBounds(props.tabId, { x: 0, y: 0, width: 0, height: 0, visible: false })
}

function navigate(): void {
  const text = address.value.trim()
  if (!text) return
  editing.value = false
  addressInput.value?.blur()
  void api
    ?.navigate(props.tabId, text)
    .then((next) => apply(next))
    .catch(() => syncAddress())
}

function onAddressFocus(): void {
  editing.value = true
  addressInput.value?.select()
}

function onAddressBlur(): void {
  editing.value = false
  syncAddress()
}

function goBack(): void {
  void api?.back(props.tabId)
}

function goForward(): void {
  void api?.forward(props.tabId)
}

function reloadOrStop(): void {
  if (loading.value) void api?.stop(props.tabId)
  else void api?.reload(props.tabId)
}

function onWindowFocusChange(focused: boolean): void {
  appFocused.value = focused
  // watch(shoudShow) 会负责显示；失焦时立刻藏，避免 view 跟着窗口闪在别的应用上层
  if (!focused) hide()
  else scheduleSync()
}

watch(
  () => [props.active, props.suspended, appFocused.value] as const,
  () => {
    if (shouldShow.value) {
      // 从隐藏切到显示：先按当前矩形摆上去，再等一帧防止母元素还没完成布局
      lastKey = ''
      flushBounds()
      void nextTick(scheduleSync)
    } else {
      hide()
    }
  }
)

/** 激活标签上报给主进程：AI / agent-browser 靠它定位「当前页」。 */
watch(
  () => props.active,
  (active) => {
    if (active) api?.setActive(props.tabId)
  },
  { immediate: true }
)

onMounted(() => {
  offChanged =
    api?.onChanged((event) => {
      if (event.tab.id === props.tabId) apply(event.tab)
    }) ?? null
  // 系统级焦点只看主进程的窗口事件；渲染层 window blur 可能是点进了网页本身
  offWindowFocus = api?.onWindowFocus((event) => onWindowFocusChange(event.focused)) ?? null

  if (placeholder.value) {
    resizeObserver = new ResizeObserver(() => scheduleSync())
    resizeObserver.observe(placeholder.value)
    // 面板拖宽/切标签改动的多是祖先尺寸，自身的 ResizeObserver 感知不到，补一层监听
    window.addEventListener('resize', scheduleSync)
    // 面板在停靠态/独立窗口之间搬家：页面 view 被挂到新窗口上，后端矩形要重新报一次
    window.addEventListener(RESYNC_EVENT, scheduleSync)
  }

  // 主进程创建时就加载了初始地址；这里拉一次当前状态，把标题/URL 补进地址栏
  void api
    ?.list()
    .then((tabs) => {
      const hit = tabs.find((tab) => tab.id === props.tabId)
      if (hit) apply(hit)
      else scheduleSync()
    })
    .catch(() => scheduleSync())

  scheduleSync()
})

onBeforeUnmount(() => {
  // 先藏再置 disposed：hide() 自己会检查 disposed，顺序反了这次隐藏会被吞掉
  hide()
  disposed = true
  offChanged?.()
  offChanged = null
  offWindowFocus?.()
  offWindowFocus = null
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', scheduleSync)
  window.removeEventListener(RESYNC_EVENT, scheduleSync)
  if (raf) cancelAnimationFrame(raf)
})

defineExpose({ focusAddress: () => addressInput.value?.focus() })
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-[var(--ec-canvas)]">
    <div
      class="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--ec-border)] px-2"
      @pointerdown.stop
    >
      <button
        type="button"
        class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent"
        title="后退"
        aria-label="后退"
        :disabled="!canGoBack"
        @click="goBack"
      >
        <ArrowLeftIcon width="13" height="13" />
      </button>
      <button
        type="button"
        class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent"
        title="前进"
        aria-label="前进"
        :disabled="!canGoForward"
        @click="goForward"
      >
        <ArrowRightIcon width="13" height="13" />
      </button>
      <button
        type="button"
        class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
        :title="loading ? '停止加载' : '重新加载'"
        :aria-label="loading ? '停止加载' : '重新加载'"
        @click="reloadOrStop"
      >
        <XIcon v-if="loading" width="12" height="12" />
        <RefreshCwIcon v-else width="13" height="13" />
      </button>
      <input
        ref="addressInput"
        v-model="address"
        type="text"
        class="h-6 min-w-0 flex-1 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-canvas-subtle)] px-2 text-[11px] text-[var(--ec-fg)] outline-none placeholder:text-[var(--ec-fg-muted)] focus:border-[var(--ec-accent)]"
        placeholder="输入地址后回车"
        spellcheck="false"
        autocomplete="off"
        @focus="onAddressFocus"
        @blur="onAddressBlur"
        @keydown.enter.prevent="navigate"
        @keydown.esc.prevent="onAddressBlur"
      />
    </div>

    <!-- 占位 div：主进程把 WebContentsView 摆到这块矩形上，这里只负责报尺寸 -->
    <div ref="placeholder" class="min-h-0 flex-1 bg-[var(--ec-canvas)]" />
  </div>
</template>
