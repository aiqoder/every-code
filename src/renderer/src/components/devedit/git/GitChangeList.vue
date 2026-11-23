<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { GitFileStatus } from '@shared/git'
import FileIcon from '../FileIcon.vue'

/**
 * 变更列表：冲突 / 已暂存 / 变更（含未跟踪）三段，每段按目录树展示。
 *
 * 行内动作只在悬停时露出；目录行可折叠，折叠状态按 rel 记录，
 * 列表刷新时只新增新目录、不打断用户已折叠的目录。
 */
const props = defineProps<{
  staged: GitFileStatus[]
  unstaged: GitFileStatus[]
  conflicted: GitFileStatus[]
  selected: string
}>()

const emit = defineEmits<{
  select: [file: GitFileStatus]
  stage: [files: GitFileStatus[]]
  unstage: [files: GitFileStatus[]]
  discard: [files: GitFileStatus[]]
  'stage-all': []
  'unstage-all': []
  stash: []
}>()

const KIND_LABEL: Record<string, string> = {
  M: 'M',
  A: 'A',
  D: 'D',
  R: 'R',
  U: 'U',
  '?': 'U'
}

function letter(file: GitFileStatus): string {
  return KIND_LABEL[file.kind] || 'M'
}

function kindClass(file: GitFileStatus): string {
  if (file.conflict) return 'text-[var(--ec-danger,#e5484d)]'
  if (file.kind === 'A' || file.kind === '?') return 'text-[var(--ec-success,#30a46c)]'
  if (file.kind === 'D') return 'text-[var(--ec-danger,#e5484d)]'
  return 'text-[var(--ec-attention,#f5a524)]'
}

interface TriNode {
  name: string
  rel: string
  dir: boolean
  file?: GitFileStatus
  children: Map<string, TriNode>
}

interface Row {
  key: string
  name: string
  rel: string
  depth: number
  dir: boolean
  file?: GitFileStatus
}

/** 把扁平路径串成目录树；未跟踪目录本身（rel 带尾 /）作为叶子目录节点。 */
function buildTree(files: GitFileStatus[]): TriNode {
  const root: TriNode = { name: '', rel: '', dir: true, children: new Map() }
  for (const file of files) {
    const rel = file.rel.replace(/\/+$/, '')
    if (!rel) continue
    const parts = rel.split('/')
    let node = root
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]
      const leaf = i === parts.length - 1
      let child = node.children.get(part)
      if (!child) {
        child = {
          name: part,
          rel: parts.slice(0, i + 1).join('/'),
          dir: !leaf,
          children: new Map()
        }
        node.children.set(part, child)
      }
      if (leaf) {
        child.file = file
        // 未跟踪目录：git status 给的是 `docs/`，节点仍然是目录。
        if (file.rel.endsWith('/')) child.dir = true
      }
      node = child
    }
  }
  return root
}

function sorted(nodes: TriNode[]): TriNode[] {
  return nodes.slice().sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

function flatten(nodes: TriNode[], depth: number, expanded: Set<string>): Row[] {
  const rows: Row[] = []
  for (const node of sorted(nodes)) {
    rows.push({
      key: node.rel,
      name: node.name,
      rel: node.rel,
      depth,
      dir: node.dir,
      file: node.file
    })
    if (node.dir && node.children.size && expanded.has(node.rel)) {
      rows.push(...flatten(Array.from(node.children.values()), depth + 1, expanded))
    }
  }
  return rows
}

const trees = computed(() => ({
  conflicted: buildTree(props.conflicted),
  staged: buildTree(props.staged),
  unstaged: buildTree(props.unstaged)
}))

const expanded = ref(new Set<string>())

/** 新出现的目录默认展开，用户折叠过的保持折叠。 */
function syncExpanded(): void {
  const dirs = new Set<string>()
  for (const tree of [trees.value.conflicted, trees.value.staged, trees.value.unstaged]) {
    const walk = (nodes: TriNode[]): void => {
      for (const node of nodes) {
        if (node.dir && node.children.size) dirs.add(node.rel)
        walk(Array.from(node.children.values()))
      }
    }
    walk(Array.from(tree.children.values()))
  }
  const next = new Set(expanded.value)
  for (const rel of dirs) if (!next.has(rel)) next.add(rel)
  expanded.value = next
}

watch(() => [props.conflicted, props.staged, props.unstaged], syncExpanded, { immediate: true })

const conflictedRows = computed(() =>
  flatten(Array.from(trees.value.conflicted.children.values()), 0, expanded.value)
)
const stagedRows = computed(() =>
  flatten(Array.from(trees.value.staged.children.values()), 0, expanded.value)
)
const unstagedRows = computed(() =>
  flatten(Array.from(trees.value.unstaged.children.values()), 0, expanded.value)
)

function toggle(rel: string, event: MouseEvent): void {
  event.stopPropagation()
  const next = new Set(expanded.value)
  if (next.has(rel)) next.delete(rel)
  else next.add(rel)
  expanded.value = next
}

const confictedFiles = computed(() => props.conflicted.length)
const stagedCount = computed(() => props.staged.length)
const unstagedCount = computed(() => props.unstaged.length)
const isEmpty = computed(() => !stagedCount.value && !unstagedCount.value && !confictedFiles.value)

function stop(event: MouseEvent): void {
  event.stopPropagation()
}

function onRowClick(row: Row): void {
  if (row.dir && row.file) {
    emit('select', row.file)
    return
  }
  if (!row.dir && row.file) emit('select', row.file)
}

function stageOne(file: GitFileStatus, event: MouseEvent): void {
  event.stopPropagation()
  const rel = file.newRel || file.rel
  emit('stage', [{ ...file, rel }])
}

function unstageOne(file: GitFileStatus, event: MouseEvent): void {
  event.stopPropagation()
  emit('unstage', [file])
}

function discardOne(file: GitFileStatus, event: MouseEvent): void {
  event.stopPropagation()
  emit('discard', [file])
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <p v-if="isEmpty" class="px-3 py-6 text-center text-xs text-[var(--ec-fg-muted)]">
      工作区干净，没有待提交的变更。
    </p>

    <!-- 改变一眼就能看到「储藏」入口，不用去翻标签 -->
    <div
      v-if="!isEmpty"
      class="flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-3 py-1.5 text-[11px]"
    >
      <span class="text-[var(--ec-fg-muted)]">未提交的改动</span>
      <span class="flex-1" />
      <button
        type="button"
        class="shrink-0 rounded-md border border-[var(--ec-border)] px-2 py-0.5 text-[var(--ec-fg-muted)] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)]"
        title="把当前改动收进储藏，工作区回到干净状态（之后在「储藏」标签里恢复）"
        @click="emit('stash')"
      >
        储藏改动
      </button>
    </div>

    <!-- 冲突 -->
    <section v-if="confictedFiles" class="shrink-0 border-b border-[var(--ec-border)]">
      <header class="flex items-center gap-2 px-3 py-1.5 text-[11px]">
        <span class="font-medium text-[var(--ec-danger,#e5484d)]">冲突 {{ confictedFiles }}</span>
        <span class="text-[var(--ec-fg-muted)]">需先解决再提交</span>
      </header>
      <ul class="pb-1">
        <li
          v-for="row in conflictedRows"
          :key="`c-${row.key}`"
          class="group flex cursor-pointer items-center gap-1.5 py-[3px] pr-2 text-xs hover:bg-[var(--ec-canvas-inset)]"
          :class="row.file && selected === row.file.rel ? 'bg-[var(--ec-canvas-inset)]' : ''"
          :style="{ paddingLeft: `${12 + row.depth * 12}px` }"
          :title="row.rel"
          @click="onRowClick(row)"
        >
          <svg
            v-if="row.dir"
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            class="shrink-0 text-[var(--ec-fg-muted)]"
            :class="expanded.has(row.rel) ? 'rotate-90' : ''"
            @click="toggle(row.rel, $event)"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
          <FileIcon :name="row.name" :dir="row.dir" :size="13" class="shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ row.name }}</span>
          <span v-if="row.file" class="font-mono text-[11px]" :class="kindClass(row.file)">U</span>
          <button
            v-if="row.file"
            type="button"
            class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-border)] hover:text-[var(--ec-fg)]"
            title="标记为已解决（暂存）"
            aria-label="标记为已解决"
            @click="stageOne(row.file, $event)"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M20 6L9 17l-5-5" />
            </svg>
          </button>
        </li>
      </ul>
    </section>

    <!-- 已暂存 -->
    <section v-if="stagedCount" class="shrink-0 border-b border-[var(--ec-border)]">
      <header class="flex items-center gap-2 px-3 py-1.5 text-[11px]">
        <span class="font-medium text-[var(--ec-fg)]">已暂存 {{ stagedCount }}</span>
        <span class="flex-1" />
        <button
          type="button"
          class="rounded px-1.5 py-0.5 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
          @click="emit('unstage-all')"
        >
          全部取消
        </button>
      </header>
      <ul class="pb-1">
        <li
          v-for="row in stagedRows"
          :key="`s-${row.key}`"
          class="group flex cursor-pointer items-center gap-1.5 py-[3px] pr-2 text-xs hover:bg-[var(--ec-canvas-inset)]"
          :class="row.file && selected === row.file.rel ? 'bg-[var(--ec-canvas-inset)]' : ''"
          :style="{ paddingLeft: `${12 + row.depth * 12}px` }"
          :title="row.rel"
          @click="onRowClick(row)"
        >
          <svg
            v-if="row.dir"
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            class="shrink-0 text-[var(--ec-fg-muted)]"
            :class="expanded.has(row.rel) ? 'rotate-90' : ''"
            @click="toggle(row.rel, $event)"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
          <FileIcon :name="row.name" :dir="row.dir" :size="13" class="shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ row.name }}</span>
          <span v-if="row.file" class="font-mono text-[11px]" :class="kindClass(row.file)">{{
            letter(row.file)
          }}</span>
          <button
            v-if="row.file"
            type="button"
            class="rounded p-1 text-[var(--ec-fg-muted)] opacity-0 hover:bg-[var(--ec-border)] hover:text-[var(--ec-fg)] group-hover:opacity-100"
            title="取消暂存"
            aria-label="取消暂存"
            @click="unstageOne(row.file, $event)"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M5 12h14" />
            </svg>
          </button>
        </li>
      </ul>
    </section>

    <!-- 变更（含未跟踪） -->
    <section v-if="unstagedCount" class="flex min-h-0 flex-col">
      <header class="flex items-center gap-2 px-3 py-1.5 text-[11px]">
        <span class="font-medium text-[var(--ec-fg)]">变更 {{ unstagedCount }}</span>
        <span class="flex-1" />
        <button
          type="button"
          class="rounded px-1.5 py-0.5 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
          @click="emit('stage-all')"
        >
          全部暂存
        </button>
      </header>
      <ul class="min-h-0 overflow-auto pb-1">
        <li
          v-for="row in unstagedRows"
          :key="`u-${row.key}`"
          class="group flex cursor-pointer items-center gap-1.5 py-[3px] pr-2 text-xs hover:bg-[var(--ec-canvas-inset)]"
          :class="row.file && selected === row.file.rel ? 'bg-[var(--ec-canvas-inset)]' : ''"
          :style="{ paddingLeft: `${12 + row.depth * 12}px` }"
          :title="row.rel"
          @click="onRowClick(row)"
        >
          <svg
            v-if="row.dir"
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            class="shrink-0 text-[var(--ec-fg-muted)]"
            :class="expanded.has(row.rel) ? 'rotate-90' : ''"
            @click="toggle(row.rel, $event)"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
          <span v-else class="w-[11px] shrink-0" />
          <FileIcon :name="row.name" :dir="row.dir" :size="13" class="shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ row.name }}</span>
          <span v-if="row.file" class="font-mono text-[11px]" :class="kindClass(row.file)">{{
            letter(row.file)
          }}</span>
          <span
            v-if="row.file"
            class="flex items-center gap-0.5 opacity-0 group-hover:opacity-100"
            @click="stop"
          >
            <button
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-border)] hover:text-[var(--ec-fg)]"
              title="暂存此文件"
              aria-label="暂存"
              @click="stageOne(row.file, $event)"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            <button
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] hover:text-[var(--ec-danger,#e5484d)]"
              title="丢弃此文件的改动"
              aria-label="丢弃改动"
              @click="discardOne(row.file, $event)"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M9 14L4 9l5-5" />
                <path d="M4 9h10a6 6 0 016 6v5" />
              </svg>
            </button>
          </span>
        </li>
      </ul>
    </section>
  </div>
</template>
