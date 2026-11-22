<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { EditorFileKind } from '@shared/editor'
import { renderMarkdown } from '@/views/chat/components/markdown'
import MarkdownBody from '@/views/chat/components/MarkdownBody.vue'
import { dirOf, fileUrl, isRelativeRef, resolveRel } from '@/lib/fileService'
import PdfPreview from './PdfPreview.vue'

/**
 * 预览面板：按文件类型路由到图片/音视频/PDF/Markdown/文本/二进制。
 * 字节一律走 ecfile:// 协议，不经过 IPC，也不做 base64 中转。
 */
const props = defineProps<{
  dir: string
  rel: string
  name: string
  kind: EditorFileKind
  size?: number
  mime?: string
  token: string
  /** 文本类由编辑器带上当前内容（可能含未保存修改）。 */
  content?: string
}>()

const emit = defineEmits<{
  edit: []
  'open-file': [rel: string]
  'open-external': []
}>()

const url = computed(() => fileUrl(props.token, props.rel))
/** 目录 token 还没到手时先别请求，否则协议会 404。 */
const ready = computed(() => !!props.token)
const broken = ref('')
const zoom = ref(1)
/** 图片原始像素尺寸；有了它，100% 就是原始大小，不再按容器拉伸。 */
const imgSize = ref<{ w: number; h: number } | null>(null)
const source = ref(false)

watch(url, () => {
  broken.value = ''
  imgSize.value = null
  zoom.value = 1
})

function fmtSize(bytes?: number): string {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const kindLabel = computed(() => {
  const map: Record<EditorFileKind, string> = {
    image: '图片',
    video: '视频',
    audio: '音频',
    pdf: 'PDF',
    markdown: 'Markdown',
    text: '文本',
    binary: '二进制'
  }
  return map[props.kind] || '文件'
})

/** 把 Markdown 里的相对图片/链接改写成协议地址，否则预览里全是碎图。 */
function rewriteMarkdown(html: string, baseRel: string, token: string): string {
  const mapRef = (value: string, attr: 'src' | 'href'): string => {
    if (!isRelativeRef(value)) return value
    let decoded = value
    try {
      decoded = decodeURIComponent(value)
    } catch {
      // 保留原值
    }
    if (!token) return value
    return attr === 'src'
      ? fileUrl(token, resolveRel(baseRel, decoded))
      : `ec-${fileUrl(token, resolveRel(baseRel, decoded))}`
  }
  return html
    .replace(
      /(<img\b[^>]*?\bsrc=")([^"]*)(")/g,
      (_m, head: string, value: string, tail: string) => {
        return `${head}${mapRef(value, 'src')}${tail}`
      }
    )
    .replace(
      /(<a\b[^>]*?\bhref=")([^"]*)("[^>]*>)/g,
      (_m, head: string, value: string, tail: string) => {
        if (!isRelativeRef(value)) return `${head}${value}${tail}`
        const rel = resolveRel(baseRel, value)
        if (!rel) return `${head}${value}${tail}`
        return `${head}${value}${tail.replace('>', ` data-ec-rel="${rel}">`)}`
      }
    )
}

const html = computed(() => {
  if (props.kind !== 'markdown') return ''
  const raw = props.content ?? ''
  return rewriteMarkdown(renderMarkdown(raw), props.rel, props.token)
})

const textPreview = computed(() => {
  if (props.kind !== 'text') return ''
  const raw = props.content ?? ''
  // 超长文本不做预览，避免一次渲染几十万字符
  if (raw.length > 200_000) return ''
  return raw
})

const dirName = computed(() => dirOf(props.rel))

function onOpenRel(rel: string): void {
  if (!rel) return
  emit('open-file', rel)
}

function zoomBy(delta: number): void {
  zoom.value = Math.max(0.2, Math.min(4, Number((zoom.value + delta).toFixed(2))))
}

function onImageLoad(event: Event): void {
  const image = event.target as HTMLImageElement
  if (image.naturalWidth > 0 && image.naturalHeight > 0) {
    imgSize.value = { w: image.naturalWidth, h: image.naturalHeight }
  }
}

function onMediaError(): void {
  broken.value = '这个编码浏览器解不了，可以尝试用系统播放器打开'
}
</script>

<template>
  <div class="absolute inset-0 flex flex-col bg-[var(--ec-canvas-subtle)]">
    <header
      class="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] bg-[var(--ec-canvas)] px-3 text-xs"
    >
      <span class="rounded bg-[var(--ec-canvas-inset)] px-1.5 py-0.5 text-[var(--ec-fg-muted)]">
        {{ kindLabel }}
      </span>
      <span class="min-w-0 truncate font-mono text-[var(--ec-fg-muted)]" :title="rel">
        {{ dirName ? `${dirName}/` : '' }}{{ name }}
      </span>
      <span v-if="size" class="shrink-0 text-[var(--ec-fg-muted)]">{{ fmtSize(size) }}</span>
      <span class="flex-1" />

      <template v-if="kind === 'image'">
        <button type="button" class="preview-btn" title="缩小" @click="zoomBy(-0.2)">−</button>
        <span class="w-10 text-center text-[var(--ec-fg-muted)]"
          >{{ Math.round(zoom * 100) }}%</span
        >
        <button type="button" class="preview-btn" title="放大" @click="zoomBy(0.2)">+</button>
        <button type="button" class="preview-btn" @click="zoom = 1">原始大小</button>
      </template>

      <template v-if="kind === 'markdown'">
        <button type="button" class="preview-btn" @click="source = !source">
          {{ source ? '预览' : '源码' }}
        </button>
      </template>

      <button
        v-if="kind === 'text' || kind === 'markdown'"
        type="button"
        class="preview-btn"
        @click="emit('edit')"
      >
        编辑
      </button>
      <button type="button" class="preview-btn" @click="emit('open-external')">系统打开</button>
    </header>

    <div class="relative min-h-0 flex-1 overflow-auto">
      <!-- 图片 -->
      <div v-if="kind === 'image'" class="min-h-full p-3">
        <img
          v-if="ready && !broken"
          :src="url"
          :alt="name"
          class="ec-preview-transparent mx-auto block rounded shadow-sm"
          :style="
            imgSize
              ? {
                  width: `${imgSize.w * zoom}px`,
                  height: `${imgSize.h * zoom}px`,
                  maxWidth: 'none'
                }
              : { maxWidth: 'none' }
          "
          @load="onImageLoad"
          @error="broken = '图片解码失败，可能不是有效的图片文件'"
        />
        <div v-else class="preview-empty">
          <p>{{ broken }}</p>
          <button type="button" class="preview-btn mt-2" @click="emit('open-external')">
            用系统应用打开
          </button>
        </div>
      </div>

      <!-- 视频 -->
      <div v-else-if="kind === 'video'" class="flex min-h-full items-center justify-center p-3">
        <video
          v-if="ready && !broken"
          :src="url"
          class="max-h-full max-w-full rounded bg-black"
          controls
          preload="metadata"
          @error="onMediaError"
        />
        <div v-else class="preview-empty">
          <p>{{ broken }}</p>
          <p class="mt-1 text-[var(--ec-fg-muted)]">常见于 HEVC 编码的 .mov，Chromium 不支持</p>
          <button type="button" class="preview-btn mt-2" @click="emit('open-external')">
            用系统播放器打开
          </button>
        </div>
      </div>

      <!-- 音频 -->
      <div v-else-if="kind === 'audio'" class="flex min-h-full items-center justify-center p-6">
        <audio
          v-if="ready && !broken"
          :src="url"
          controls
          preload="metadata"
          @error="onMediaError"
        />
        <div v-else class="preview-empty">
          <p>{{ broken }}</p>
          <button type="button" class="preview-btn mt-2" @click="emit('open-external')">
            用系统播放器打开
          </button>
        </div>
      </div>

      <!-- PDF -->
      <PdfPreview
        v-else-if="kind === 'pdf' && ready"
        :src="url"
        :name="name"
        @open-external="emit('open-external')"
      />

      <!-- Markdown -->
      <div v-else-if="kind === 'markdown'" class="min-h-full">
        <pre v-if="source" class="ec-preview-source">{{ content || '' }}</pre>
        <div v-else class="ec-preview-doc">
          <MarkdownBody :content="content || ''" :rendered-html="html" @open-rel="onOpenRel" />
        </div>
      </div>

      <!-- 文本/代码 -->
      <div v-else-if="kind === 'text'" class="min-h-full">
        <pre v-if="textPreview" class="ec-preview-source">{{ textPreview }}</pre>
        <div v-else class="preview-empty">
          <p>文件较大（{{ fmtSize(size) }}），不在这里整篇预览</p>
          <button type="button" class="preview-btn mt-2" @click="emit('edit')">进编辑器看</button>
        </div>
      </div>

      <!-- 其他二进制 -->
      <div v-else class="flex min-h-full items-center justify-center p-6">
        <div class="preview-empty">
          <p class="text-sm text-[var(--ec-fg)]">{{ name }}</p>
          <p class="mt-1">{{ mime || '二进制文件' }} · {{ fmtSize(size) }}</p>
          <p class="mt-1">这种格式没有内置预览，可以交给系统应用。</p>
          <button type="button" class="preview-btn mt-2" @click="emit('open-external')">
            用系统应用打开
          </button>
        </div>
      </div>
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
.preview-btn:hover {
  background: var(--ec-canvas-inset);
  color: var(--ec-fg);
}
.preview-empty {
  max-width: 420px;
  border-radius: 10px;
  border: 1px solid var(--ec-border);
  background: var(--ec-canvas);
  padding: 16px;
  text-align: center;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ec-fg-muted);
}
.ec-preview-doc {
  width: min(100%, 1120px);
  margin: 0 auto;
  padding: 32px clamp(20px, 4vw, 48px) 64px;
}
.ec-preview-source {
  margin: 0;
  white-space: pre;
  font-family: Menlo, Consolas, 'Courier New', monospace;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ec-fg);
}
.ec-preview-transparent {
  background-color: var(--ec-canvas);
  background-image:
    linear-gradient(45deg, var(--ec-canvas-inset) 25%, transparent 25%),
    linear-gradient(-45deg, var(--ec-canvas-inset) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--ec-canvas-inset) 75%),
    linear-gradient(-45deg, transparent 75%, var(--ec-canvas-inset) 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    0 8px,
    8px -8px,
    -8px 0;
}
</style>
