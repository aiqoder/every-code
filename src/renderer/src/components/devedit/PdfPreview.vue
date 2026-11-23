<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/**
 * PDF 预览：pdfjs 渲染到 canvas，按容器宽度自适应，逐页加载。
 *
 * 不走 Electron 自带查看器：它需要 plugins: true，且自定义协议读 PDF 有已知问题、
 * 41 起改成 OOPIF 后出过宿主拦截内部 frame 导致黑屏的回归。pdfjs 完全在渲染进程里，
 * 离线可用、可控分页与缩放。
 */
const props = defineProps<{ src: string; name: string }>()
const emit = defineEmits<{ 'open-external': [] }>()

/** 随包分发的 pdfjs 资源，由主进程以 ecfile://asset 协议提供（不占端口）。 */
const CMAP_URL = 'ecfile://asset/cmaps/'
const STANDARD_FONT_URL = 'ecfile://asset/fonts/'

type PdfModule = typeof import('pdfjs-dist')
let pdfjs: PdfModule | null = null
let workerReady = false
let doc: PDFDocumentProxy | null = null
let loadingTask: ReturnType<PdfModule['getDocument']> | null = null
let renderToken = 0

const container = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const total = ref(0)
const pageNo = ref(1)
const zoom = ref(1)
const status = ref<'loading' | 'ready' | 'error'>('loading')
const errorText = ref('')
const rendering = ref(false)

async function ensurePdf(): Promise<PdfModule> {
  if (!pdfjs) pdfjs = await import('pdfjs-dist')
  if (!workerReady) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    workerReady = true
  }
  return pdfjs
}

async function load(): Promise<void> {
  status.value = 'loading'
  errorText.value = ''
  try {
    const module = await ensurePdf()
    const task = module.getDocument({
      url: props.src,
      // 中文 PDF 常靠预定义 CMap 解码 GBK/Big5 编码，缺 cmaps 会整段缺字；
      // 标准字体则兜住没内嵌字体的西文 PDF。
      cMapUrl: CMAP_URL,
      cMapPacked: true,
      standardFontDataUrl: STANDARD_FONT_URL,
      useSystemFonts: true
    })
    loadingTask = task
    doc = await task.promise
    total.value = doc.numPages
    pageNo.value = 1
    status.value = 'ready'
    await render()
  } catch (err) {
    status.value = 'error'
    errorText.value = err instanceof Error ? err.message : String(err)
  }
}

async function render(): Promise<void> {
  const pdf = doc
  const el = canvas.value
  if (!pdf || !el) return
  const token = ++renderToken
  rendering.value = true
  try {
    const page = await pdf.getPage(pageNo.value)
    if (token !== renderToken) return
    const base = page.getViewport({ scale: 1 })
    const width = (container.value?.clientWidth || 720) - 32
    const fit = Math.max(0.2, width / base.width)
    const viewport = page.getViewport({ scale: fit * zoom.value })
    const ratio = window.devicePixelRatio || 1
    el.width = Math.floor(viewport.width * ratio)
    el.height = Math.floor(viewport.height * ratio)
    el.style.width = `${Math.floor(viewport.width)}px`
    el.style.height = `${Math.floor(viewport.height)}px`
    const ctx = el.getContext('2d')
    if (!ctx) return
    // 用 transform 做 DPR 放大，pdfjs 会按它换算 canvas 内部尺寸
    await page.render({
      canvas: el,
      canvasContext: ctx,
      viewport,
      transform: [ratio, 0, 0, ratio, 0, 0]
    }).promise
  } catch (err) {
    // 切换页码/关闭时的取消是正常流程，不当错误处理
    if (token === renderToken && status.value === 'ready') {
      errorText.value = err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (token === renderToken) rendering.value = false
  }
}

function go(delta: number): void {
  const next = Math.max(1, Math.min(total.value, pageNo.value + delta))
  if (next === pageNo.value) return
  pageNo.value = next
  void render()
}

function onPageInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  pageNo.value = Math.max(1, Math.min(total.value, Math.round(value)))
  void render()
}

function zoomBy(delta: number): void {
  zoom.value = Math.max(0.4, Math.min(4, Number((zoom.value + delta).toFixed(2))))
  void render()
}

watch(
  () => props.src,
  () => {
    doc = null
    void load()
  }
)
onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  renderToken += 1
  loadingTask?.destroy().catch(() => undefined)
  loadingTask = null
  doc = null
})
</script>

<template>
  <div class="flex min-h-full flex-col">
    <div
      class="sticky top-0 z-10 flex h-9 items-center justify-center gap-2 border-b border-[var(--ec-border)] bg-[var(--ec-canvas)] px-3 text-xs"
    >
      <button type="button" class="preview-btn" :disabled="pageNo <= 1" @click="go(-1)">
        上一页
      </button>
      <input
        class="w-12 rounded border border-[var(--ec-border)] bg-[var(--ec-field)] px-1.5 py-0.5 text-center text-xs text-[var(--ec-fg)] outline-none"
        :value="pageNo"
        :disabled="status !== 'ready'"
        @change="onPageInput"
      />
      <span class="text-[var(--ec-fg-muted)]">/ {{ total || '—' }}</span>
      <button type="button" class="preview-btn" :disabled="pageNo >= total" @click="go(1)">
        下一页
      </button>
      <span class="mx-1 h-px w-4 bg-[var(--ec-border)]" />
      <button type="button" class="preview-btn" title="缩小" @click="zoomBy(-0.2)">−</button>
      <span class="w-10 text-center text-[var(--ec-fg-muted)]">{{ Math.round(zoom * 100) }}%</span>
      <button type="button" class="preview-btn" title="放大" @click="zoomBy(0.2)">+</button>
    </div>

    <div ref="container" class="flex min-h-0 flex-1 justify-center overflow-auto p-4">
      <div v-if="status === 'loading'" class="self-center text-xs text-[var(--ec-fg-muted)]">
        正在加载 PDF…
      </div>
      <div
        v-else-if="status === 'error'"
        class="self-center rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] p-4 text-center text-xs text-[var(--ec-fg-muted)]"
      >
        <p class="text-[var(--ec-fg)]">{{ name }}</p>
        <p class="mt-1">PDF 渲染失败：{{ errorText }}</p>
        <button type="button" class="preview-btn mt-2" @click="emit('open-external')">
          用系统应用打开
        </button>
      </div>
      <canvas v-show="status === 'ready'" ref="canvas" class="ec-pdf-canvas" />
    </div>
  </div>
</template>

<style scoped>
.preview-btn {
  border-radius: 6px;
  padding: 2px 8px;
  color: var(--ec-fg-muted);
  font-size: 12px;
}
.preview-btn:hover:not(:disabled) {
  background: var(--ec-canvas-inset);
  color: var(--ec-fg);
}
.preview-btn:disabled {
  opacity: 0.4;
}
.ec-pdf-canvas {
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
</style>
