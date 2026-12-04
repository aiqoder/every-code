<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CheckLineIcon from '@/components/icons/CheckLineIcon.vue'
import ChevronRightLineIcon from '@/components/icons/ChevronRightLineIcon.vue'
import CodeIcon from '@/components/icons/CodeIcon.vue'
import EyeIcon from '@/components/icons/EyeIcon.vue'
import EyeOffIcon from '@/components/icons/EyeOffIcon.vue'
import MinusIcon from '@/components/icons/MinusIcon.vue'
import PlusLineIcon from '@/components/icons/PlusLineIcon.vue'
import UndoIcon from '@/components/icons/UndoIcon.vue'
import type { GitFileStatus } from '@shared/git'
import FileIcon from '../FileIcon.vue'

/**
 * 变更列表：冲突 / 已暂存 / 变更（含未跟踪）三段，每段按目录树展示。
 *
 * 行内动作只在悬停时露出；目录行可折叠，折叠状态按 rel 记录，
 * 列表刷新时只新增新目录、不打断用户已折叠的目录。
 * 只有一个子目录且自身不含文件的目录链会压成 `a.b` 一行，少占纵向空间。
 *
 * 右键菜单承载「跳转到原文件」与「忽略」：忽略这类不常用动作不再占悬停行宽。
 */
const props = defineProps<{
  staged: GitFileStatus[]
  unstaged: GitFileStatus[]
  conflicted: GitFileStatus[]
  selected: string
  /** 被用户在面板里忽略的路径（目录以 / 结尾）。 */
  hidden: string[]
}>()

const emit = defineEmits<{
  select: [file: GitFileStatus]
  stage: [files: GitFileStatus[]]
  unstage: [files: GitFileStatus[]]
  discard: [files: GitFileStatus[]]
  /** 在变更列表里忽略某个文件（isDir=false）或整个目录（isDir=true）。 */
  hide: [rel: string, isDir: boolean]
  unhide: [entry: string]
  /** 在代码编辑器里打开这个文件（右键菜单「跳转到原文件」）。 */
  'open-file': [rel: string]
  'unhide-all': []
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
  /** 目录行包含的全部变更文件，用于整目录暂存 / 取消暂存。 */
  files: GitFileStatus[]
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

/**
 * 目录链压缩：`a/b` 中 a 只挂着 b 这一个子目录、自己又没有文件时，
 * 合成一行显示 `a.b`，省掉每层目录各占一行的纵向空间。
 * 返回实际承载文件与子节点的那个节点，以及合并后的显示名。
 */
function compact(node: TriNode): { node: TriNode; name: string } {
  let shown = node
  let name = node.name
  while (!shown.file && shown.dir && shown.children.size === 1) {
    const only = Array.from(shown.children.values())[0]
    // 只有「纯中间目录」才合并：子节点是文件（含未跟踪目录那种 file+dir 节点）就停在这。
    if (!only.dir || only.file) break
    name = `${name}.${only.name}`
    shown = only
  }
  return { node: shown, name }
}

function flatten(nodes: TriNode[], depth: number, expanded: Set<string>): Row[] {
  const rows: Row[] = []
  for (const node of sorted(nodes)) {
    const shown = compact(node)
    const children = Array.from(shown.node.children.values())
    rows.push({
      key: shown.node.rel,
      name: shown.name,
      rel: shown.node.rel,
      depth,
      dir: shown.node.dir,
      file: shown.node.file,
      files: shown.node.file ? [shown.node.file] : collectFiles(shown.node)
    })
    if (shown.node.dir && children.length && expanded.has(shown.node.rel)) {
      rows.push(...flatten(children, depth + 1, expanded))
    }
  }
  return rows
}

/** 收集目录下的全部变更文件（含更深层子目录）。 */
function collectFiles(node: TriNode): GitFileStatus[] {
  const files: GitFileStatus[] = []
  const walk = (current: TriNode): void => {
    if (current.file) files.push(current.file)
    for (const child of current.children.values()) walk(child)
  }
  walk(node)
  return files
}

const trees = computed(() => ({
  conflicted: buildTree(props.conflicted),
  staged: buildTree(props.staged),
  unstaged: buildTree(props.unstaged)
}))

const expanded = ref(new Set<string>())
/**
 * 已经被自动展开过一次的目录。
 *
 * 只靠 expanded 判断「这个目录是不是新的」是错的：用户折叠后它同样不在
 * expanded 里，列表一刷新（面板每 5 秒轮询 status）就会被当成新目录重新塞回去，
 * 于是折叠立刻失效。这里单独记住见过的目录，只有真正第一次出现才自动展开。
 */
const autoExpanded = new Set<string>()

function collectDirs(): Set<string> {
  const dirs = new Set<string>()
  for (const tree of [trees.value.conflicted, trees.value.staged, trees.value.unstaged]) {
    const walk = (nodes: TriNode[]): void => {
      for (const node of nodes) {
        // 按压缩后的节点登记：只有真正被渲染成可折叠行的目录才需要展开状态。
        const shown = compact(node).node
        if (shown.dir && shown.children.size) dirs.add(shown.rel)
        walk(Array.from(shown.children.values()))
      }
    }
    walk(Array.from(tree.children.values()))
  }
  return dirs
}

/** 新出现的目录默认展开，用户折叠过的保持折叠。 */
function syncExpanded(): void {
  const dirs = collectDirs()
  const next = new Set(expanded.value)
  for (const rel of dirs) {
    if (autoExpanded.has(rel)) continue
    autoExpanded.add(rel)
    next.add(rel)
  }
  // 目录彻底消失（例如改动已提交）时忘掉记录，它下次出现再自动展开。
  for (const rel of autoExpanded) if (!dirs.has(rel)) autoExpanded.delete(rel)
  for (const rel of next) if (!dirs.has(rel)) next.delete(rel)
  const changed =
    next.size !== expanded.value.size || [...next].some((rel) => !expanded.value.has(rel))
  if (changed) expanded.value = next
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

function discardOne(file: GitFileStatus, event: MouseEvent): void {
  event.stopPropagation()
  emit('discard', [file])
}

/** 行级暂存：文件行只加自己，目录行加上它下面所有层级的文件。 */
function stageRow(row: Row, event: MouseEvent): void {
  event.stopPropagation()
  if (row.dir) {
    if (row.files.length) emit('stage', row.files)
    return
  }
  if (row.file) {
    const rel = row.file.newRel || row.file.rel
    emit('stage', [{ ...row.file, rel }])
  }
}

function unstageRow(row: Row, event: MouseEvent): void {
  event.stopPropagation()
  if (!row.files.length) return
  emit('unstage', row.files)
}

/** 忽略这个文件 / 整个目录：只是不在变更列表显示，仓库里的忽略规则不动。 */
/**
 * 右键菜单：挂在窗口坐标系上（fixed），打开时收到窗口的点击 / Esc / 滚动就收起。
 * 只有一行两三个动作，用不着单独的浮层组件。
 */
const menu = ref<{ x: number; y: number; row: Row; canHide: boolean } | null>(null)

function closeMenu(): void {
  menu.value = null
}

function onRowContextMenu(row: Row, canHide: boolean, event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()
  const width = 208
  const height = canHide ? 84 : 48
  menu.value = {
    x: Math.min(event.clientX, window.innerWidth - width - 8),
    y: Math.min(event.clientY, window.innerHeight - height - 8),
    row,
    canHide
  }
}

/** 跳转到原文件：文件行才有意义，目录行不给这个动作。 */
function menuOpenFile(): void {
  const current = menu.value
  if (!current?.row.file) return
  const rel = current.row.file.rel
  closeMenu()
  emit('open-file', rel)
}

function menuHide(): void {
  const current = menu.value
  if (!current?.canHide) return
  const target = current.row.file ? current.row.file.rel : current.row.rel
  const isDir = current.row.dir
  closeMenu()
  if (target) emit('hide', target, isDir)
}

function onWindowClick(): void {
  if (menu.value) closeMenu()
}

function onWindowKey(event: KeyboardEvent): void {
  if (menu.value && event.key === 'Escape') {
    event.stopPropagation()
    closeMenu()
  }
}

onMounted(() => {
  // 用冒泡阶段：菜单按钮自己先处理点击再关闭，capture 阶段会在按钮收到 click 之前把菜单卸掉。
  window.addEventListener('click', onWindowClick)
  window.addEventListener('resize', onWindowClick)
  window.addEventListener('keydown', onWindowKey, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('click', onWindowClick)
  window.removeEventListener('resize', onWindowClick)
  window.removeEventListener('keydown', onWindowKey, true)
})

function hiddenLabel(entry: string): string {
  return entry.replace(/\/+$/, '')
}

function hiddenIsDir(entry: string): boolean {
  return entry.endsWith('/')
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <p v-if="isEmpty" class="px-3 py-6 text-center text-xs text-[var(--ec-fg-muted)]">
      {{
        hidden.length
          ? '没有待提交的变更（部分路径已在下方忽略）。'
          : '工作区干净，没有待提交的变更。'
      }}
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
          @contextmenu="onRowContextMenu(row, false, $event)"
        >
          <ChevronRightLineIcon
            v-if="row.dir"
            width="11"
            height="11"
            class="shrink-0 text-[var(--ec-fg-muted)]"
            :class="expanded.has(row.rel) ? 'rotate-90' : ''"
            @click="toggle(row.rel, $event)"
          />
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
            <CheckLineIcon width="13" height="13" />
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
          @contextmenu="onRowContextMenu(row, false, $event)"
        >
          <ChevronRightLineIcon
            v-if="row.dir"
            width="11"
            height="11"
            class="shrink-0 text-[var(--ec-fg-muted)]"
            :class="expanded.has(row.rel) ? 'rotate-90' : ''"
            @click="toggle(row.rel, $event)"
          />
          <FileIcon :name="row.name" :dir="row.dir" :size="13" class="shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ row.name }}</span>
          <span v-if="row.file" class="font-mono text-[11px]" :class="kindClass(row.file)">{{
            letter(row.file)
          }}</span>
          <button
            v-if="row.files.length"
            type="button"
            class="rounded p-1 text-[var(--ec-fg-muted)] opacity-0 hover:bg-[var(--ec-border)] hover:text-[var(--ec-fg)] group-hover:opacity-100"
            :title="row.dir ? '取消暂存这个目录' : '取消暂存'"
            aria-label="取消暂存"
            @click="unstageRow(row, $event)"
          >
            <MinusIcon width="13" height="13" />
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
          @contextmenu="onRowContextMenu(row, true, $event)"
        >
          <ChevronRightLineIcon
            v-if="row.dir"
            width="11"
            height="11"
            class="shrink-0 text-[var(--ec-fg-muted)]"
            :class="expanded.has(row.rel) ? 'rotate-90' : ''"
            @click="toggle(row.rel, $event)"
          />
          <span v-else class="w-[11px] shrink-0" />
          <FileIcon :name="row.name" :dir="row.dir" :size="13" class="shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ row.name }}</span>
          <span v-if="row.file" class="font-mono text-[11px]" :class="kindClass(row.file)">{{
            letter(row.file)
          }}</span>
          <span
            v-if="row.files.length"
            class="flex items-center gap-0.5 opacity-0 group-hover:opacity-100"
            @click="stop"
          >
            <button
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-border)] hover:text-[var(--ec-fg)]"
              :title="row.dir ? '暂存这个目录里的全部改动' : '暂存此文件'"
              :aria-label="row.dir ? '暂存目录' : '暂存'"
              @click="stageRow(row, $event)"
            >
              <PlusLineIcon width="13" height="13" />
            </button>
            <button
              v-if="row.file && !row.dir"
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] hover:text-[var(--ec-danger,#e5484d)]"
              title="丢弃此文件的改动"
              aria-label="丢弃改动"
              @click="discardOne(row.file, $event)"
            >
              <UndoIcon width="13" height="13" />
            </button>
          </span>
        </li>
      </ul>
    </section>

    <!-- 已忽略：只在本面板隐藏，随时可以逐条恢复 -->
    <section v-if="hidden.length" class="shrink-0 border-t border-[var(--ec-border)]">
      <header class="flex items-center gap-2 px-3 py-1.5 text-[11px]">
        <span class="font-medium text-[var(--ec-fg)]">已忽略 {{ hidden.length }}</span>
        <span class="min-w-0 flex-1 truncate text-[var(--ec-fg-muted)]">
          只在此列表隐藏，未写入 .gitignore
        </span>
        <button
          type="button"
          class="shrink-0 rounded px-1.5 py-0.5 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
          @click="emit('unhide-all')"
        >
          全部恢复
        </button>
      </header>
      <ul class="max-h-28 overflow-auto pb-1">
        <li
          v-for="entry in hidden"
          :key="`h-${entry}`"
          class="group flex items-center gap-1.5 py-[3px] pl-3 pr-2 text-xs"
        >
          <FileIcon
            :name="hiddenLabel(entry)"
            :dir="hiddenIsDir(entry)"
            :size="13"
            class="shrink-0 opacity-70"
          />
          <span class="min-w-0 flex-1 truncate text-[var(--ec-fg-muted)]" :title="entry">{{
            hiddenLabel(entry)
          }}</span>
          <button
            type="button"
            class="rounded p-1 text-[var(--ec-fg-muted)] opacity-0 hover:bg-[var(--ec-border)] hover:text-[var(--ec-fg)] group-hover:opacity-100"
            title="恢复显示（重新出现在变更列表）"
            aria-label="恢复显示"
            @click="emit('unhide', entry)"
          >
            <EyeIcon width="13" height="13" />
          </button>
        </li>
      </ul>
    </section>

    <!-- 右键菜单：跳转到原文件 / 忽略 -->
    <div
      v-if="menu"
      class="fixed z-[70] w-52 overflow-hidden rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] p-1 text-[var(--ec-fg)] shadow-2xl"
      :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
      @click.stop
      @contextmenu.prevent.stop
    >
      <div class="truncate px-2.5 py-1.5 text-[11px] text-[var(--ec-fg-muted)]">
        {{ menu.row.file ? menu.row.file.rel : menu.row.rel }}
      </div>
      <button
        v-if="menu.row.file"
        type="button"
        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--ec-canvas-inset)]"
        @click="menuOpenFile"
      >
        <CodeIcon width="13" height="13" class="shrink-0 text-[var(--ec-fg-muted)]" />
        跳转到原文件
      </button>
      <button
        v-if="menu.canHide"
        type="button"
        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-[var(--ec-canvas-inset)]"
        @click="menuHide"
      >
        <EyeOffIcon width="13" height="13" class="shrink-0 text-[var(--ec-fg-muted)]" />
        {{ menu.row.dir ? '忽略这个目录' : '忽略此文件' }}
      </button>
    </div>
  </div>
</template>
