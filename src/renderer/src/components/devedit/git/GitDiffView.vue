<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { GitDiffHunk, GitDiffResult, GitImageDiffResult } from '@shared/git'
import { gitService } from '@/lib/gitService'

/**
 * 单文件差异视图。
 *
 * 统一视图：左侧旧行号、中间新行号、右侧内容。行号空位用「·」占位，
 * 让增删行的对齐关系一眼可见。hunk 头单独成行，便于折叠。
 *
 * 图片（二进制）文件没有行级补丁，改为向主进程取两侧原始字节，
 * 并排展示「修改前 / 修改后」。
 */
const props = defineProps<{
  /** 仓库根目录，取图片对比数据时需要。 */
  dir: string
  diff: GitDiffResult | null
  /** 该文件是否还有未暂存改动（决定「暂存」按钮是否可用）。 */
  canStage: boolean
  loading?: boolean
  /** 当前展示的是否为暂存侧。 */
  staged: boolean
}>()

const emit = defineEmits<{
  stage: []
  unstage: []
  'toggle-side': []
}>()

const collapsed = ref<Set<number>>(new Set())

function toggleHunk(index: number): void {
  const next = new Set(collapsed.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  collapsed.value = next
}

const total = computed(() => {
  const diff = props.diff
  if (!diff) return { added: 0, deleted: 0 }
  return { added: diff.added, deleted: diff.deleted }
})

function lineClass(type: GitDiffHunk['lines'][number]['type']): string {
  if (type === 'add') return 'bg-[color-mix(in_srgb,var(--ec-success,#30a46c)_16%,transparent)]'
  if (type === 'del') return 'bg-[color-mix(in_srgb,var(--ec-danger,#e5484d)_16%,transparent)]'
  return ''
}

function signOf(type: GitDiffHunk['lines'][number]['type']): string {
  if (type === 'add') return '+'
  if (type === 'del') return '−'
  return ' '
}

/** 图片扩展名判断；其它二进制文件仍只显示一句说明。 */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i
const isImage = computed(() => IMAGE_EXT.test(props.diff?.rel || ''))

const imageDiff = ref<GitImageDiffResult | null>(null)
const imageLoading = ref(false)
/** 请求序号：连续切换文件时丢掉过期结果，避免旧图盖新图。 */
let imageSeq = 0

/** 适应窗口 ↔ 原始尺寸。 */
const fit = ref(true)
const dims = ref<{ before: string; after: string }>({ before: '', after: '' })

/** 棋盘格底纹：透明 PNG 换背景后能看出边界。 */
const checker = {
  backgroundImage:
    'linear-gradient(45deg, rgba(127,127,127,0.12) 25%, transparent 25%),' +
    'linear-gradient(-45deg, rgba(127,127,127,0.12) 25%, transparent 25%),' +
    'linear-gradient(45deg, transparent 75%, rgba(127,127,127,0.12) 75%),' +
    'linear-gradient(-45deg, transparent 75%, rgba(127,127,127,0.12) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0'
}

async function loadImageDiff(): Promise<void> {
  const current = props.diff
  const seq = ++imageSeq
  dims.value = { before: '', after: '' }
  if (!current || !current.binary || !isImage.value || !props.dir) {
    imageDiff.value = null
    imageLoading.value = false
    return
  }
  imageLoading.value = true
  const res = await gitService.imageDiff(props.dir, current.rel, { staged: props.staged })
  if (seq !== imageSeq) return
  imageDiff.value = res
  imageLoading.value = false
}

watch(() => props.diff, loadImageDiff, { immediate: true })

function fmtSize(bytes?: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function onImageLoad(event: Event, side: 'before' | 'after'): void {
  const img = event.target as HTMLImageElement
  if (!img?.naturalWidth) return
  dims.value = { ...dims.value, [side]: `${img.naturalWidth} × ${img.naturalHeight}` }
}
</script>

<template>
  <section class="flex min-h-0 flex-col">
    <header class="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-3">
      <span class="min-w-0 flex-1 truncate font-mono text-xs" :title="diff?.rel">{{
        diff?.rel || ''
      }}</span>
      <span v-if="total.added" class="shrink-0 text-[11px] text-[var(--ec-success,#30a46c)]"
        >+{{ total.added }}</span
      >
      <span v-if="total.deleted" class="shrink-0 text-[11px] text-[var(--ec-danger,#e5484d)]"
        >−{{ total.deleted }}</span
      >
      <button
        type="button"
        class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
        @click="emit('toggle-side')"
      >
        {{ staged ? '看工作区' : '看已暂存' }}
      </button>
      <button
        v-if="!staged && canStage"
        type="button"
        class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
        @click="emit('stage')"
      >
        暂存此文件
      </button>
      <button
        v-else-if="staged"
        type="button"
        class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
        @click="emit('unstage')"
      >
        取消暂存
      </button>
    </header>

    <div
      v-if="loading"
      class="flex flex-1 items-center justify-center text-xs text-[var(--ec-fg-muted)]"
    >
      读取差异…
    </div>

    <div
      v-else-if="!diff"
      class="flex flex-1 items-center justify-center px-6 text-center text-xs text-[var(--ec-fg-muted)]"
    >
      左侧选择一个变更文件查看差异。
    </div>

    <div
      v-else-if="diff.error"
      class="m-3 rounded-lg border border-[color-mix(in_srgb,var(--ec-danger)_40%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger,#e5484d)]"
    >
      {{ diff.error }}
    </div>

    <div v-else-if="diff.binary" class="flex min-h-0 flex-1 flex-col">
      <div
        v-if="!isImage"
        class="flex flex-1 items-center justify-center text-xs text-[var(--ec-fg-muted)]"
      >
        二进制文件，不展示行级差异。
      </div>

      <div
        v-else-if="imageLoading"
        class="flex flex-1 items-center justify-center text-xs text-[var(--ec-fg-muted)]"
      >
        读取图片…
      </div>

      <div
        v-else-if="imageDiff && !imageDiff.ok"
        class="m-3 rounded-lg border border-[color-mix(in_srgb,var(--ec-danger)_40%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger,#e5484d)]"
      >
        {{ imageDiff.error || '图片读取失败' }}
      </div>

      <div v-else-if="imageDiff" class="min-h-0 flex-1 overflow-auto p-3">
        <div class="mb-2 flex items-center justify-between gap-2 text-[11px]">
          <span class="text-[var(--ec-fg-muted)]">图片对比 · 同时展示修改前与修改后</span>
          <button
            type="button"
            class="shrink-0 whitespace-nowrap rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
            @click="fit = !fit"
          >
            {{ fit ? '原始尺寸' : '适应窗口' }}
          </button>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <figure
            class="flex min-w-0 flex-col overflow-hidden rounded-lg border border-[var(--ec-border)]"
          >
            <figcaption
              class="flex items-center justify-between gap-2 border-b border-[var(--ec-border)] bg-[var(--ec-canvas)] px-2 py-1 text-[11px]"
            >
              <span class="truncate text-[var(--ec-fg)]">修改前 · {{ imageDiff.beforeLabel }}</span>
              <span class="shrink-0 text-[var(--ec-fg-muted)]">{{ dims.before }}</span>
            </figcaption>
            <div
              class="flex min-h-[140px] flex-1 items-center justify-center overflow-auto p-2"
              :style="checker"
            >
              <p
                v-if="!imageDiff.before.dataUrl"
                class="px-2 py-6 text-center text-[11px] text-[var(--ec-fg-muted)]"
              >
                {{
                  imageDiff.before.tooLarge
                    ? '图片超过体积上限，暂不预览'
                    : '该版本不存在（新增文件）'
                }}
              </p>
              <img
                v-else
                :src="imageDiff.before.dataUrl"
                alt="修改前的图片"
                class="rounded"
                :class="fit ? 'max-h-[70vh] max-w-full object-contain' : 'max-w-none'"
                @load="onImageLoad($event, 'before')"
              />
            </div>
            <div
              v-if="imageDiff.before.dataUrl"
              class="border-t border-[var(--ec-border)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)]"
            >
              {{ fmtSize(imageDiff.before.size) }}
            </div>
          </figure>

          <figure
            class="flex min-w-0 flex-col overflow-hidden rounded-lg border border-[var(--ec-border)]"
          >
            <figcaption
              class="flex items-center justify-between gap-2 border-b border-[var(--ec-border)] bg-[var(--ec-canvas)] px-2 py-1 text-[11px]"
            >
              <span class="truncate text-[var(--ec-fg)]">修改后 · {{ imageDiff.afterLabel }}</span>
              <span class="shrink-0 text-[var(--ec-fg-muted)]">{{ dims.after }}</span>
            </figcaption>
            <div
              class="flex min-h-[140px] flex-1 items-center justify-center overflow-auto p-2"
              :style="checker"
            >
              <p
                v-if="!imageDiff.after.dataUrl"
                class="px-2 py-6 text-center text-[11px] text-[var(--ec-fg-muted)]"
              >
                {{
                  imageDiff.after.tooLarge
                    ? '图片超过体积上限，暂不预览'
                    : '该版本不存在（文件已删除）'
                }}
              </p>
              <img
                v-else
                :src="imageDiff.after.dataUrl"
                alt="修改后的图片"
                class="rounded"
                :class="fit ? 'max-h-[70vh] max-w-full object-contain' : 'max-w-none'"
                @load="onImageLoad($event, 'after')"
              />
            </div>
            <div
              v-if="imageDiff.after.dataUrl"
              class="border-t border-[var(--ec-border)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)]"
            >
              {{ fmtSize(imageDiff.after.size) }}
            </div>
          </figure>
        </div>
      </div>
    </div>

    <div
      v-else-if="!diff.hunks.length"
      class="flex flex-1 items-center justify-center text-xs text-[var(--ec-fg-muted)]"
    >
      没有差异内容。
    </div>

    <div v-else class="min-h-0 flex-1 overflow-auto font-mono text-[12px] leading-[1.55]">
      <div v-for="(hunk, index) in diff.hunks" :key="`${hunk.oldStart}-${hunk.newStart}-${index}`">
        <div
          class="sticky top-0 z-10 flex cursor-pointer items-center gap-2 border-y border-[var(--ec-border)] bg-[var(--ec-canvas)] px-3 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
          :title="collapsed.has(index) ? '展开这段' : '折叠这段'"
          @click="toggleHunk(index)"
        >
          <span class="text-[var(--ec-accent)]">{{ collapsed.has(index) ? '▸' : '▾' }}</span>
          <span>{{ hunk.header }}</span>
        </div>
        <template v-if="!collapsed.has(index)">
          <div
            v-for="(line, lineIndex) in hunk.lines"
            :key="`${index}-${lineIndex}`"
            class="flex items-start gap-0"
            :class="lineClass(line.type)"
          >
            <span
              class="w-10 shrink-0 select-none border-r border-[var(--ec-border)] pr-1 text-right text-[11px] text-[var(--ec-fg-muted)]"
            >
              {{ line.oldNo ?? '' }}
            </span>
            <span
              class="w-10 shrink-0 select-none border-r border-[var(--ec-border)] pr-1 text-right text-[11px] text-[var(--ec-fg-muted)]"
            >
              {{ line.newNo ?? '' }}
            </span>
            <span class="w-4 shrink-0 select-none text-center text-[var(--ec-fg-muted)]">{{
              signOf(line.type)
            }}</span>
            <span class="min-w-0 flex-1 whitespace-pre-wrap break-words pr-3">{{ line.text }}</span>
          </div>
        </template>
        <div v-else class="px-3 py-1 text-[11px] text-[var(--ec-fg-muted)]">
          已折叠 {{ hunk.lines.length }} 行
        </div>
      </div>
      <div v-if="diff.truncated" class="px-3 py-2 text-[11px] text-[var(--ec-fg-muted)]">
        差异过大，仅展示前一部分。
      </div>
    </div>
  </section>
</template>
