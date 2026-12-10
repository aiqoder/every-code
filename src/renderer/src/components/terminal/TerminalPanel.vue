<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useThemeStore } from '@/stores/themeStore'
import { openExternalUrl } from '@/lib/openExternal'
import { findUrlAt } from '@/lib/terminalLinks'
import type { TerminalSessionInfo } from '../../../../shared/terminal'

/**
 * 终端面板：xterm.js 只负责「显示 + 键盘」，真正的进程在主进程的 node-pty 里。
 *
 * 数据通路：pty.onData → 主进程 16ms 攒批 → IPC(terminal:data) → term.write。
 * 反过来 term.onData → IPC(terminal:write) → pty.write，按键走 send 不等回执。
 *
 * 会话是常驻的：一个页签对应主进程里的一个 pty，面板挂载只是「接上」它（attach），
 * 卸载（收起弹窗、切走视图）只断监听，不杀进程——这样目录里跑的 npm run dev 不会被带走。
 */
const props = defineProps<{
  /** 要接上的会话 id；页签由弹窗创建，面板只负责显示 */
  sessionId?: string
  /** 没有 sessionId 时的兜底工作目录（独立使用面板时） */
  cwd?: string
  /** 只读：AI 镜像页签用，不接收键盘输入、不能写回 pty */
  readonly?: boolean
}>()

const emit = defineEmits<{
  /** 进程退出（用户敲了 exit 或 shell 崩了） */
  exit: [code: number]
  /** 接上会话后把信息交回去，页签标题靠它 */
  ready: [info: TerminalSessionInfo]
}>()

const theme = useThemeStore()

const host = ref<HTMLElement | null>(null)
const errorText = ref('')
const loading = ref(true)
const exited = ref(false)

let term: Terminal | null = null
let fitAddon: FitAddon | null = null
let attachedId = ''
let offData: (() => void) | null = null
let offExit: (() => void) | null = null
let observer: ResizeObserver | null = null
let fitFrame = 0
let disposed = false
/** 正在创建/接入会话时不要并发再来一次，否则会起两个 shell。 */
let starting = false

const darkPalette = {
  background: '#0d1117',
  foreground: '#c9d1d9',
  cursor: '#58a6ff',
  cursorAccent: '#0d1117',
  selectionBackground: 'rgba(56, 139, 253, 0.35)',
  black: '#484f58',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#b1bac4',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#f0f6fc'
}

const lightPalette = {
  background: '#ffffff',
  foreground: '#24292f',
  cursor: '#0969da',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(9, 105, 218, 0.22)',
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#7d4e00',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f'
}

function palette(): typeof darkPalette {
  return theme.isDark ? darkPalette : lightPalette
}

const background = computed(() => (theme.isDark ? darkPalette.background : lightPalette.background))

let fitTimers: ReturnType<typeof setTimeout>[] = []

function applyFit(): void {
  const el = host.value
  // 弹窗收起时容器是 display:none，此时 fit 会算出 1 列，把常驻进程的 pty 也挤成 1 列。
  if (!el || el.offsetWidth === 0 || el.offsetHeight === 0) return
  try {
    fitAddon?.fit()
  } catch {
    // 容器被隐藏时 fit 会抛，忽略即可
  }
}

/**
 * 面板是弹窗挂载进来的，第一帧的宽高常常还没定下来：
 * 只 fit 一次会按错误的宽度算出列数（表现为输出提前换行、右边留白）。
 * 所以第一帧算一次，再补两拍，字体就绪后再补一次。
 */
function fit(): void {
  if (!term || !fitAddon || !host.value) return
  if (fitFrame) cancelAnimationFrame(fitFrame)
  fitFrame = requestAnimationFrame(() => {
    applyFit()
    for (const timer of fitTimers) clearTimeout(timer)
    fitTimers = [setTimeout(applyFit, 60), setTimeout(applyFit, 240)]
  })
}

function onResize(): void {
  fit()
}

async function start(): Promise<void> {
  if (!term || !window.api?.terminal || starting) return
  starting = true
  loading.value = true
  errorText.value = ''
  try {
    const api = window.api.terminal
    const result = props.sessionId
      ? await api.attach({ id: props.sessionId, cols: term.cols, rows: term.rows })
      : await api.create({ cwd: props.cwd || undefined, cols: term.cols, rows: term.rows })
    // 面板已经卸载了：这是常驻会话，不能顺手杀掉（另一个视图/下一次打开还要用）。
    if (disposed) return
    attachedId = result.info.id
    emit('ready', result.info)
    // 复用的会话把之前的输出重放一遍，画面能接上（包括正在跑的构建日志）。
    // 前置 \x1b[0m：replay 是从滚动尾部截的，可能断在半个转义序列上，先复位避免首行错色。
    if (result.replay) term.write(`\x1b[0m${result.replay}`)
    exited.value = false
    // 迟到 attach：进程早就退出、exit 广播已经错过了，这里补一行退出提示（AI 页签会保留到清理前）。
    if (result.info.exited) {
      exited.value = true
      term.write(`\r\n\x1b[90m[进程已退出]\x1b[0m\r\n`)
    }
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : String(err)
  } finally {
    starting = false
    loading.value = false
  }
}

/** 鼠标落在哪个单元格（视口行列），坐标系以 xterm 的 .xterm-screen 为准。 */
function cellAt(event: MouseEvent): { row: number; col: number } | null {
  if (!term || !host.value) return null
  const screen = host.value.querySelector('.xterm-screen') as HTMLElement | null
  if (!screen) return null
  const rect = screen.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const col = Math.floor((event.clientX - rect.left) / (rect.width / term.cols))
  const row = Math.floor((event.clientY - rect.top) / (rect.height / term.rows))
  if (col < 0 || row < 0 || col >= term.cols || row >= term.rows) return null
  return { row, col }
}

/** 该单元格所在行、该列位置上的网址。 */
function urlAtCell(row: number, col: number): string | null {
  if (!term) return null
  const line = term.buffer.active.getLine(term.buffer.active.viewportY + row)
  if (!line) return null
  return findUrlAt(line.translateToString(true), col)
}

function linkScreen(): HTMLElement | null {
  return (host.value?.querySelector('.xterm-screen') as HTMLElement | null) ?? null
}

function onHostMove(event: MouseEvent): void {
  const cell = cellAt(event)
  const url = cell ? urlAtCell(cell.row, cell.col) : null
  const screen = linkScreen()
  if (screen) {
    // xterm 自己在 .xterm-screen 上设了 cursor:text，这里按需覆盖成手型。
    screen.style.cursor = url ? 'pointer' : ''
    screen.title = url ?? ''
  }
}

let pressAt: { x: number; y: number } | null = null

function onHostDown(event: MouseEvent): void {
  pressAt = event.button === 0 ? { x: event.clientX, y: event.clientY } : null
}

function onHostUp(event: MouseEvent): void {
  const start = pressAt
  pressAt = null
  if (!start || event.button !== 0) return
  // 拖动过就是在选文本，不能当成点链接。
  if (Math.abs(event.clientX - start.x) > 4 || Math.abs(event.clientY - start.y) > 4) return
  const cell = cellAt(event)
  const url = cell ? urlAtCell(cell.row, cell.col) : null
  if (!url) return
  event.preventDefault()
  event.stopPropagation()
  openExternalUrl(url)
}

const linkListeners: Array<{ el: HTMLElement; type: string; fn: (event: Event) => void }> = []

/**
 * 自己实现终端里的网址点击。
 *
 * 用窗口坐标反查 xterm 视口单元格，再从缓冲区文本里取出该列所在的 http(s) 链接，
 * 点击（而不是拖选）时交给系统浏览器打开；不依赖 addon 的链接悬停实现，
 * 这样在 DOM 渲染器下也能稳定命中。
 */
function bindLinkClicks(): void {
  const el = host.value
  if (!el || linkListeners.length) return
  const handler: Record<string, (event: Event) => void> = {
    mousemove: (event) => onHostMove(event as MouseEvent),
    mousedown: (event) => onHostDown(event as MouseEvent),
    mouseup: (event) => onHostUp(event as MouseEvent)
  }
  for (const [type, fn] of Object.entries(handler)) {
    el.addEventListener(type, fn)
    linkListeners.push({ el, type, fn })
  }
}

function unbindLinkClicks(): void {
  for (const { el, type, fn } of linkListeners) el.removeEventListener(type, fn)
  linkListeners.length = 0
  pressAt = null
  const screen = linkScreen()
  if (screen) {
    screen.style.cursor = ''
    screen.title = ''
  }
}

function buildTerminal(): boolean {
  if (!host.value) return false
  const api = window.api?.terminal
  if (!api) {
    errorText.value = '当前环境没有终端能力（preload 未暴露 terminal）'
    return false
  }
  term = new Terminal({
    fontSize: 12,
    lineHeight: 1.25,
    fontFamily:
      '"SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, "Noto Sans Mono CJK SC", monospace',
    // 只读页签（AI 镜像）不接受键盘输入，也不显示可输入的闪烁光标。
    cursorBlink: !props.readonly,
    disableStdin: props.readonly,
    scrollback: 5000,
    theme: palette(),
    allowTransparency: true
  })
  fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
  term.open(host.value)
  bindLinkClicks()
  fit()
  if (!props.readonly) {
    term.onData((data) => {
      if (attachedId) window.api?.terminal.write(attachedId, data)
    })
  }
  term.onResize(({ cols, rows }) => {
    if (attachedId) window.api?.terminal.resize(attachedId, cols, rows)
  })
  offData = api.onData((event) => {
    if (event.id === attachedId) term?.write(event.data)
  })
  offExit = api.onExit((event) => {
    if (event.id !== attachedId) return
    attachedId = ''
    exited.value = true
    term?.write(`\r\n\x1b[90m[进程已退出，code=${event.exitCode}]\x1b[0m\r\n`)
    emit('exit', event.exitCode)
  })
  return true
}

async function boot(): Promise<void> {
  if (!buildTerminal()) return
  const api = window.api?.terminal
  if (!api) return
  // 只读页签（AI 镜像）的数据来自主进程已有的 pty，只是把文本写进 xterm，
  // 不依赖本机能否新开终端，跳过可用性门槛直接接上。
  if (props.readonly) {
    await start()
    return
  }
  // 先问一遍可用性：Linux 上 node-pty 需要编译，加载失败时给出可读原因。
  const availability = await api.availability().catch(() => null)
  if (disposed) return
  if (!availability) {
    errorText.value = '终端能力查询失败'
    return
  }
  if (!availability.available) {
    errorText.value = availability.reason || '当前环境不支持终端'
    return
  }
  await start()
}

onMounted(() => {
  void boot()
  if (host.value) {
    observer = new ResizeObserver(() => fit())
    observer.observe(host.value)
    if (host.value.parentElement) observer.observe(host.value.parentElement)
    window.addEventListener('resize', onResize)
    // 字体没就绪时量出来的字符宽度会偏大，列数就偏少。
    void document.fonts?.ready.then(() => fit())
  }
})

function detach(): void {
  offData?.()
  offExit?.()
  offData = null
  offExit = null
  attachedId = ''
}

onBeforeUnmount(() => {
  disposed = true
  if (fitFrame) cancelAnimationFrame(fitFrame)
  for (const timer of fitTimers) clearTimeout(timer)
  fitTimers = []
  observer?.disconnect()
  observer = null
  window.removeEventListener('resize', onResize)
  // 只断开监听，pty 留着继续跑；下次打开同一个目录会复用并重放输出。
  detach()
  unbindLinkClicks()
  term?.dispose()
  term = null
  fitAddon = null
})

watch(
  () => props.sessionId,
  (next, prev) => {
    // 页签被替换（重开）：旧会话由弹窗负责结束，这里接到新会话上。
    if (next === prev || !term || !next) return
    detach()
    term.reset()
    void start()
  }
)

watch(
  () => theme.isDark,
  () => {
    if (term) term.options.theme = palette()
  }
)

async function clear(): Promise<void> {
  term?.clear()
}

function focus(): void {
  term?.focus()
}

/** 面板从隐藏恢复显示时用：先按当前尺寸重算列数，再交还焦点（只读页签不抢焦点）。 */
function refit(): void {
  fit()
  if (!props.readonly) term?.focus()
}

defineExpose({ clear, focus, refit })
</script>

<template>
  <div class="terminal-host relative h-full min-h-0 w-full">
    <div ref="host" class="h-full w-full" @click="focus()" />
    <div
      v-if="errorText"
      class="terminal-hint absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <p class="text-sm text-[var(--ec-danger)]">终端不可用</p>
      <p class="max-w-[460px] text-xs leading-relaxed text-[var(--ec-fg-muted)]">{{ errorText }}</p>
    </div>
    <div
      v-else-if="loading"
      class="terminal-hint pointer-events-none absolute inset-0 flex items-center justify-center"
    >
      <p class="text-xs text-[var(--ec-fg-muted)]">正在启动 shell…</p>
    </div>
  </div>
</template>

<style scoped>
.terminal-host {
  background: v-bind(background);
}
</style>
