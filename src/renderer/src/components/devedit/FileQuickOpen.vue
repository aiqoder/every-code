<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { EditorContentHit, EditorFileHit } from '@shared/editor'
import { fileService } from '@/lib/fileService'

/**
 * 编辑器里的快速搜索浮层：⌘P 按文件名、⌘⇧F 按内容。
 * 排序和扫描都在主进程做，这里只负责输入、键盘选择和渲染前几十条结果。
 */
const props = defineProps<{
  visible: boolean
  dir: string
  mode: 'file' | 'content'
}>()

const emit = defineEmits<{
  close: []
  open: [rel: string, line?: number]
}>()

const query = ref('')
const files = ref<EditorFileHit[]>([])
const matches = ref<EditorContentHit[]>([])
const active = ref(0)
const loading = ref(false)
const errorText = ref('')
const truncated = ref(false)
const total = ref(0)
const regex = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)

let timer: ReturnType<typeof setTimeout> | null = null
let seq = 0

const isContent = computed(() => props.mode === 'content')
const placeholder = computed(() =>
  isContent.value ? '在目录里搜内容（至少 2 个字符）' : '按文件名搜索，支持路径和驼峰缩写'
)

const rows = computed(() => {
  if (isContent.value) return matches.value.length
  return files.value.length
})

watch(
  () => props.visible,
  async (visible) => {
    if (!visible) {
      timer && clearTimeout(timer)
      query.value = ''
      files.value = []
      matches.value = []
      errorText.value = ''
      return
    }
    active.value = 0
    await nextTick()
    inputRef.value?.focus()
    void search()
  }
)

watch([query, regex], () => {
  if (!props.visible) return
  active.value = 0
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void search(), isContent.value ? 220 : 80)
})

async function search(): Promise<void> {
  const text = query.value.trim()
  const mine = ++seq
  errorText.value = ''
  truncated.value = false
  if (!props.dir) {
    errorText.value = '先选择工作目录'
    return
  }
  if (isContent.value && text.length < 2) {
    matches.value = []
    return
  }
  loading.value = true
  try {
    if (isContent.value) {
      const result = await fileService.searchContent(props.dir, text, {
        regex: regex.value,
        ignoreCase: true
      })
      if (mine !== seq) return
      if (!result.ok) errorText.value = result.error || '搜索失败'
      matches.value = result.items
      truncated.value = Boolean(result.truncated)
      total.value = result.items.length
    } else {
      const result = await fileService.searchFiles(props.dir, text, 60)
      if (mine !== seq) return
      if (!result.ok) errorText.value = result.error || '搜索失败'
      files.value = result.items
      truncated.value = Boolean(result.truncated)
      total.value = result.total || result.items.length
    }
  } finally {
    if (mine === seq) loading.value = false
  }
}

function pick(index = active.value): void {
  if (isContent.value) {
    const hit = matches.value[index]
    if (hit) emit('open', hit.rel, hit.line)
    return
  }
  const hit = files.value[index]
  if (hit) emit('open', hit.rel)
}

function move(delta: number): void {
  const count = rows.value
  if (count === 0) return
  active.value = (active.value + delta + count) % count
  const el = document.querySelector('.ec-quick-row.active')
  el?.scrollIntoView({ block: 'nearest' })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    move(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    move(-1)
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    pick()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

/** 文件名命中片段高亮：按查询里的字符顺序标出位置。 */
function nameSegments(name: string, q: string): { text: string; hit: boolean }[] {
  const text = name
  const needle = q.trim().toLowerCase()
  if (!needle || needle.includes('/')) return [{ text, hit: false }]
  const lower = text.toLowerCase()
  const marks: boolean[] = new Array(text.length).fill(false)
  let cursor = 0
  for (const ch of needle) {
    const index = lower.indexOf(ch, cursor)
    if (index < 0) break
    marks[index] = true
    cursor = index + 1
  }
  const segments: { text: string; hit: boolean }[] = []
  for (let i = 0; i < text.length; i += 1) {
    const hit = marks[i]
    const last = segments[segments.length - 1]
    if (last && last.hit === hit) last.text += text[i]
    else segments.push({ text: text[i], hit })
  }
  return segments
}

/** 内容结果：命中片段前后各留一点上下文，命中处单独上色。 */
function matchParts(hit: EditorContentHit): { before: string; hit: string; after: string } {
  const text = hit.text
  const start = Math.max(0, hit.col)
  const end = Math.min(text.length, start + hit.length)
  return { before: text.slice(0, start), hit: text.slice(start, end), after: text.slice(end) }
}

function dirOfRel(rel: string): string {
  const index = rel.lastIndexOf('/')
  return index < 0 ? '' : rel.slice(0, index + 1)
}

const contentRows = computed(() =>
  matches.value.map((item) => ({ ...item, parts: matchParts(item) }))
)
</script>

<template>
  <div
    v-if="visible"
    class="absolute inset-x-3 top-3 z-40 mx-auto max-w-2xl overflow-hidden rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] shadow-2xl"
  >
    <div class="flex items-center gap-2 border-b border-[var(--ec-border)] px-3 py-2">
      <span
        class="rounded bg-[var(--ec-canvas-inset)] px-1.5 py-0.5 text-[11px] text-[var(--ec-fg-muted)]"
      >
        {{ isContent ? '内容' : '文件名' }}
      </span>
      <input
        ref="inputRef"
        v-model="query"
        class="min-w-0 flex-1 bg-transparent text-sm text-[var(--ec-fg)] outline-none placeholder:text-[var(--ec-fg-muted)]"
        :placeholder="placeholder"
        spellcheck="false"
        @keydown="onKeydown"
      />
      <button
        v-if="isContent"
        type="button"
        class="rounded px-1.5 py-0.5 text-[11px]"
        :class="
          regex
            ? 'bg-[color-mix(in_srgb,var(--ec-accent)_16%,transparent)] text-[var(--ec-accent)]'
            : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)]'
        "
        title="按正则搜索"
        @click="regex = !regex"
      >
        .*
      </button>
      <span class="text-[11px] text-[var(--ec-fg-muted)]">
        {{ loading ? '搜索中…' : truncated ? `${total}+` : total }}
      </span>
    </div>

    <p
      v-if="errorText"
      class="border-b border-[var(--ec-border)] px-3 py-2 text-xs text-[var(--ec-danger)]"
    >
      {{ errorText }}
    </p>

    <div class="max-h-[420px] overflow-auto py-1">
      <p
        v-if="!loading && rows === 0"
        class="px-3 py-6 text-center text-xs text-[var(--ec-fg-muted)]"
      >
        {{ query.trim() ? '没有匹配结果' : '输入关键词开始搜索' }}
      </p>

      <!-- 文件名 -->
      <template v-if="!isContent">
        <button
          v-for="(item, index) in files"
          :key="item.rel"
          type="button"
          class="ec-quick-row flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
          :class="{ active: index === active }"
          @mouseenter="active = index"
          @click="pick(index)"
        >
          <span class="min-w-0 flex-1 truncate">
            <span class="text-[var(--ec-fg-muted)]">{{ dirOfRel(item.rel) }}</span>
            <span class="font-medium text-[var(--ec-fg)]">
              <template v-for="(seg, i) in nameSegments(item.name, query)" :key="i">
                <span :class="seg.hit ? 'text-[var(--ec-accent)]' : ''">{{ seg.text }}</span>
              </template>
            </span>
          </span>
        </button>
      </template>

      <!-- 内容 -->
      <template v-else>
        <button
          v-for="(item, index) in contentRows"
          :key="`${item.rel}:${item.line}:${item.col}`"
          type="button"
          class="ec-quick-row flex w-full flex-col gap-0.5 px-3 py-1.5 text-left"
          :class="{ active: index === active }"
          @mouseenter="active = index"
          @click="pick(index)"
        >
          <span class="flex items-center gap-2 text-[11px] text-[var(--ec-fg-muted)]">
            <span class="truncate">{{ item.rel }}</span>
            <span class="shrink-0">:{{ item.line }}</span>
          </span>
          <span class="truncate font-mono text-xs text-[var(--ec-fg)]">
            <span>{{ item.parts.before }}</span
            ><span class="bg-[color-mix(in_srgb,var(--ec-attention)_28%,transparent)]">{{
              item.parts.hit
            }}</span
            ><span>{{ item.parts.after }}</span>
          </span>
        </button>
      </template>
    </div>

    <p class="border-t border-[var(--ec-border)] px-3 py-1.5 text-[10px] text-[var(--ec-fg-muted)]">
      ↑↓ 选择 · Enter 打开 · Esc 关闭
    </p>
  </div>
</template>

<style scoped>
.ec-quick-row.active {
  background: color-mix(in srgb, var(--ec-accent) 12%, transparent);
}
</style>
