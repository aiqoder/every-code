<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { folderLabel } from '@/lib/workspaceLabel'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import FolderArrowRightIcon from '@/components/icons/FolderArrowRightIcon.vue'
import PencilIcon from '@/components/icons/PencilIcon.vue'
import TrashIcon from '@/components/icons/TrashIcon.vue'
import FolderPlusIcon from '@/components/icons/FolderPlusIcon.vue'
import GroupPlusIcon from '@/components/icons/GroupPlusIcon.vue'
import MoreIcon from '@/components/icons/MoreIcon.vue'
import SquarePenIcon from '@/components/icons/SquarePenIcon.vue'
import ChatIcon from '@/components/icons/ChatIcon.vue'
import ChevronRightIcon from '@/components/icons/ChevronRightIcon.vue'
import OverlayScrollbar from '@/components/ui/OverlayScrollbar.vue'
import UiMenu from '@/components/ui/UiMenu.vue'
import type { MenuOption } from '@/components/ui/types'
import DirectoryActivity, {
  type DirActivityRun,
  type DirActivityTerminal
} from './DirectoryActivity.vue'

/** 一个分组（= 重命名后的工作空间），只是一组目录的容器。 */
export interface DirectoryGroup {
  id: number
  name: string
  directories: string[]
}

/** 目录下一级的活动：待办数 + 正在进行的会话 + 打开的终端。 */
export interface DirectoryActivityData {
  todos: number
  runs: DirActivityRun[]
  terminals: DirActivityTerminal[]
}

const props = defineProps<{
  /** 全部分组；侧栏跨分组展示，有分组的目录按分组折叠 */
  groups: DirectoryGroup[]
  /** 不属于任何分组的目录，平铺展示 */
  ungrouped: string[]
  /** 当前选中的目录 */
  workspace: string
  /** 当前所在分组 id；null 表示未分组作用域 */
  activeGroupId: number | null
  /** 用户自定义的目录名称，key 为目录路径 */
  workspaceNames?: Record<string, string>
  /** 目录下一级的活动，key 为目录路径；没有活动的目录不出现在这张表里 */
  activity?: Record<string, DirectoryActivityData>
  /** 首次加载中：先不渲染列表，避免本地缓存（带日期的旧目录）先闪一下再被服务端列表替换 */
  loading?: boolean
}>()

const emit = defineEmits<{
  /** 新建对话；带 path 表示在指定项目下新建，不带则创建一个新项目 */
  create: [path?: string]
  select: [path: string]
  /** 双击目录（图标或名称）：在系统文件管理器中打开源文件夹 */
  open: [path: string]
  /** 编辑该目录（改名，不切换当前目录） */
  edit: [path: string]
  /** 打开文件夹选择器，把目录加入分组 */
  addDirectory: []
  /** 把拖入的文件夹加入分组 */
  addFolder: [path: string]
  /** 从所在分组移除目录（不删本机文件）；groupId 为 null 表示未分组 */
  dropDirectory: [path: string, groupId: number | null]
  /** 新增分组 */
  addGroup: []
  /** 把目录移到某个分组；groupId 为 null 表示移到未分组 */
  moveDirectory: [path: string, groupId: number | null, fromGroupId: number | null]
  /** 打开「移动到分组」弹窗（选择在弹窗里完成，不再塞进下拉菜单） */
  movePrompt: [path: string, fromGroupId: number | null]
  /** 重命名分组 */
  renameGroup: [groupId: number]
  /** 删除（归档）分组 */
  deleteGroup: [groupId: number]
  /** 点目录下的待办：切到任务页签并选中该目录 */
  openTodos: [path: string]
  /** 点正在进行的会话：跳到该目录并打开这条对话 */
  openRun: [path: string, conversationId: number]
  /** 点打开的终端：切到该目录并挂上这个终端会话 */
  openTerminal: [path: string, sessionId: string]
}>()

const activePath = computed(() => props.workspace.trim())

/** 折叠的分组 id；默认展开，用户点 header 可折叠。 */
const collapsed = reactive(new Set<number>())
function toggleGroup(id: number): void {
  if (collapsed.has(id)) collapsed.delete(id)
  else collapsed.add(id)
}

function label(path: string): string {
  return folderLabel(path, (props.workspaceNames || {})[path] || '')
}

/**
 * 目录图标按路径取一个固定的色相：同一目录每次渲染颜色不变，
 * 不同目录彼此可区分，侧栏不再是一排灰线。改动目录名不影响着色。
 */
const FOLDER_TONES = ['blue', 'violet', 'teal', 'amber', 'orange', 'pink', 'cyan'] as const
function folderTone(path: string): string {
  let hash = 0
  for (let i = 0; i < path.length; i += 1) hash = (hash * 31 + path.charCodeAt(i)) | 0
  return `is-${FOLDER_TONES[Math.abs(hash) % FOLDER_TONES.length]}`
}

/** 该目录的活动条目；没有活动时返回空对象，让整块不占位。 */
function activityOf(path: string): DirectoryActivityData {
  return props.activity?.[path] || { todos: 0, runs: [], terminals: [] }
}

/** 目录操作菜单：打开文件夹、编辑项目、移入分组（弹窗选择）、移除项目。 */
function actionOptions(fromGroupId: number | null): MenuOption[] {
  const items: MenuOption[] = [
    { label: '打开文件夹', key: 'open', icon: FolderIcon },
    { type: 'divider', key: 'd-open' },
    { label: '编辑项目', key: 'edit', icon: PencilIcon }
  ]
  // 有其它分组可去、或当前在分组内可移回未分组时，才展示「移动到分组」。
  const hasTarget = props.groups.some((group) => group.id !== fromGroupId) || fromGroupId !== null
  if (hasTarget) {
    items.push({ label: '移动到分组…', key: 'move', icon: FolderArrowRightIcon })
  }
  items.push({ type: 'divider', key: 'd-remove' })
  items.push({ label: '移除项目', key: 'drop', danger: true, icon: TrashIcon })
  return items
}

/** 分组菜单：重命名 / 删除分组。 */
function groupOptions(): MenuOption[] {
  return [
    { label: '重命名分组', key: 'rename', icon: PencilIcon },
    { type: 'divider', key: 'd-group' },
    { label: '删除分组', key: 'delete', danger: true, icon: TrashIcon, hint: '项目转未分组' }
  ]
}

function onGroupAction(groupId: number, key: string | number): void {
  if (key === 'rename') emit('renameGroup', groupId)
  if (key === 'delete') emit('deleteGroup', groupId)
}

function onAction(path: string, fromGroupId: number | null, key: string | number): void {
  if (key === 'open') {
    emit('open', path)
    return
  }
  if (key === 'edit') {
    emit('edit', path)
    return
  }
  if (key === 'drop') {
    emit('dropDirectory', path, fromGroupId)
    return
  }
  if (typeof key === 'string' && key.startsWith('g:')) {
    emit('moveDirectory', path, Number(key.slice(2)), fromGroupId)
    return
  }
  if (key === 'none') emit('moveDirectory', path, null, fromGroupId)
  if (key === 'move') emit('movePrompt', path, fromGroupId)
}

/** 双击目录：在系统文件管理器中打开源文件夹（没有真实路径的兜底行不响应）。 */
function onOpenFolder(path: string): void {
  const target = (path || '').trim()
  if (!target) return
  emit('open', target)
}

const dragging = ref(false)
/** 项目列表的滚动容器：浮层滚动条挂在它上面，避免原生滚动条在移入/移出时不刷新。 */
const dirScroller = ref<HTMLElement | null>(null)

function onDragOver(event: DragEvent): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  dragging.value = true
}

function onDragLeave(event: DragEvent): void {
  const next = event.relatedTarget as Node | null
  if (next && (event.currentTarget as HTMLElement).contains(next)) return
  dragging.value = false
}

/** 拖入文件夹：直接把它加入当前作用域分组（或未分组）。 */
function onDrop(event: DragEvent): void {
  event.preventDefault()
  dragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (!file || !window.api?.files) return
  const path = window.api.files.pathForFile(file)
  if (path) emit('addFolder', path)
}

const hasAnything = computed(
  () =>
    props.groups.some((group) => group.directories.length > 0) ||
    props.ungrouped.length > 0 ||
    Boolean(activePath.value)
)
</script>

<template>
  <aside class="flex w-[196px] shrink-0 flex-col">
    <div class="flex shrink-0 flex-col gap-1 px-2 pt-2 pb-1">
      <button
        type="button"
        title="新项目：新建项目或从 Git 克隆"
        class="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs text-[var(--ec-fg)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        @click="emit('create')"
      >
        <SquarePenIcon class="dir-new-icon h-4 w-4 shrink-0" :stroke-width="1.6" />
        新建项目
      </button>
    </div>

    <header class="group/head flex h-10 shrink-0 items-center gap-1 px-3.5">
      <h1
        class="min-w-0 flex-1 truncate text-xs font-semibold tracking-tight text-[var(--ec-fg-muted)]"
      >
        项目
      </h1>
      <!-- 新建目录 / 新建分组：贴在「目录」右侧，鼠标移入标题行才出现 -->
      <div
        class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-focus-within/head:opacity-100 group-hover/head:opacity-100"
      >
        <button
          type="button"
          title="新建项目"
          aria-label="新建项目"
          class="grid h-6 w-6 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] hover:text-[var(--ec-fg)]"
          @click="emit('addDirectory')"
        >
          <FolderPlusIcon class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="新建分组"
          aria-label="新建分组"
          class="grid h-6 w-6 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] hover:text-[var(--ec-fg)]"
          @click="emit('addGroup')"
        >
          <GroupPlusIcon class="h-3.5 w-3.5" />
        </button>
      </div>
    </header>

    <div class="relative min-h-0 flex-1">
      <p v-if="loading" class="px-3.5 py-2 text-xs text-[var(--ec-fg-muted)]">正在读取项目…</p>
      <nav
        v-else
        ref="dirScroller"
        class="dir-list h-full w-full overflow-auto px-2 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        :class="dragging ? 'drop-active' : ''"
        aria-label="项目"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDrop"
      >
        <p v-if="!hasAnything" class="px-2 py-2 text-xs text-[var(--ec-fg-muted)]">
          还没有项目。直接在下方描述你想做什么，发送后会自动建一个项目目录；鼠标移到「项目」右侧也可以选择已有文件夹。
        </p>

        <!-- 有分组的目录：按分组折叠 -->
        <section v-for="group in groups" :key="group.id" class="mb-1">
          <div
            class="group/group flex h-8 w-full items-center gap-0.5 rounded-md px-1.5 text-[12.5px] font-medium text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)] hover:text-[var(--ec-fg)]"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px] font-medium leading-5 text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
              :aria-expanded="!collapsed.has(group.id)"
              :title="group.name"
              @click="toggleGroup(group.id)"
            >
              <ChevronRightIcon
                class="dir-group-chevron h-3.5 w-3.5 shrink-0 transition-transform"
                :class="collapsed.has(group.id) ? '' : 'rotate-90'"
              />
              <span class="min-w-0 flex-1 truncate">{{ group.name || `分组 #${group.id}` }}</span>
            </button>
            <div
              class="hidden shrink-0 items-center group-hover/group:flex group-focus-within/group:flex"
            >
              <UiMenu :options="groupOptions()" @select="onGroupAction(group.id, $event)">
                <button
                  type="button"
                  title="分组操作"
                  aria-label="分组操作"
                  class="grid h-5 w-5 place-items-center rounded text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                >
                  <MoreIcon class="h-3 w-3" />
                </button>
              </UiMenu>
            </div>
          </div>

          <div v-if="!collapsed.has(group.id)">
            <template v-for="path in group.directories" :key="path">
              <div
                class="group/folder flex h-8 items-center gap-0.5 rounded-md pr-1"
                :class="
                  activePath === path
                    ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]'
                    : 'hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]'
                "
              >
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 pl-2 text-left"
                  :class="
                    activePath === path
                      ? 'text-[var(--ec-fg)]'
                      : 'text-[var(--ec-fg-muted)] group-hover/folder:text-[var(--ec-fg)]'
                  "
                  :aria-current="activePath === path ? 'page' : undefined"
                  :title="path"
                  @click="emit('select', path)"
                  @dblclick="onOpenFolder(path)"
                >
                  <FolderIcon
                    class="dir-folder-icon h-3.5 w-3.5 shrink-0"
                    :class="folderTone(path)"
                    title="双击打开项目文件夹"
                  />
                  <span class="min-w-0 flex-1">
                    <span
                      class="block truncate text-sm text-[var(--ec-fg)]"
                      :class="activePath === path ? 'font-medium' : ''"
                    >
                      {{ label(path) }}
                    </span>
                  </span>
                </button>
                <!-- 操作按钮在行内：hover 才出现，挤占标题宽度；行高固定 h-8，所以不会造成列表高度抖动 -->
                <div
                  class="hidden shrink-0 items-center gap-0.5 rounded-md pl-1 group-hover/folder:flex group-focus-within/folder:flex"
                >
                  <button
                    type="button"
                    title="在该项目新建对话"
                    aria-label="在该项目新建对话"
                    class="grid h-6 w-6 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                    @click="emit('create', path)"
                  >
                    <ChatIcon class="h-3.5 w-3.5" />
                  </button>
                  <UiMenu
                    class="shrink-0"
                    :options="actionOptions(group.id)"
                    @select="onAction(path, group.id, $event)"
                  >
                    <button
                      type="button"
                      title="更多操作"
                      aria-label="更多操作"
                      class="grid h-6 w-6 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                    >
                      <MoreIcon class="h-3.5 w-3.5" />
                    </button>
                  </UiMenu>
                </div>
              </div>
              <!-- 目录下一级：待办数量、正在进行的会话、打开的终端 -->
              <DirectoryActivity
                v-bind="activityOf(path)"
                @open-todos="emit('openTodos', path)"
                @open-run="emit('openRun', path, $event)"
                @open-terminal="emit('openTerminal', path, $event)"
              />
            </template>
          </div>
        </section>

        <!-- 未分组目录：直接平铺，不再套「未分组」标题 -->
        <div v-if="ungrouped.length" class="mb-1">
          <template v-for="path in ungrouped" :key="path">
            <div
              class="group/folder flex h-8 items-center gap-0.5 rounded-md pr-1"
              :class="
                activePath === path
                  ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]'
                  : 'hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]'
              "
            >
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 pl-2 text-left"
                :class="
                  activePath === path
                    ? 'text-[var(--ec-fg)]'
                    : 'text-[var(--ec-fg-muted)] group-hover/folder:text-[var(--ec-fg)]'
                "
                :aria-current="activePath === path ? 'page' : undefined"
                :title="path"
                @click="emit('select', path)"
                @dblclick="onOpenFolder(path)"
              >
                <FolderIcon
                  class="dir-folder-icon h-3.5 w-3.5 shrink-0"
                  :class="folderTone(path)"
                  title="双击打开项目文件夹"
                />
                <span class="min-w-0 flex-1">
                  <span
                    class="block truncate text-sm text-[var(--ec-fg)]"
                    :class="activePath === path ? 'font-medium' : ''"
                  >
                    {{ label(path) }}
                  </span>
                </span>
              </button>
              <div
                class="hidden shrink-0 items-center gap-0.5 rounded-md pl-1 group-hover/folder:flex group-focus-within/folder:flex"
              >
                <button
                  type="button"
                  title="在该目录新建对话"
                  aria-label="在该目录新建对话"
                  class="grid h-6 w-6 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                  @click="emit('create', path)"
                >
                  <ChatIcon class="h-3.5 w-3.5" />
                </button>
                <UiMenu
                  class="shrink-0"
                  :options="actionOptions(null)"
                  @select="onAction(path, null, $event)"
                >
                  <button
                    type="button"
                    title="更多操作"
                    aria-label="更多操作"
                    class="grid h-6 w-6 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                  >
                    <MoreIcon class="h-3.5 w-3.5" />
                  </button>
                </UiMenu>
              </div>
            </div>
            <!-- 目录下一级：待办数量、正在进行的会话、打开的终端 -->
            <DirectoryActivity
              v-bind="activityOf(path)"
              @open-todos="emit('openTodos', path)"
              @open-run="emit('openRun', path, $event)"
              @open-terminal="emit('openTerminal', path, $event)"
            />
          </template>
        </div>

        <p v-if="dragging" class="drop-hint">松开即可把文件夹加入分组</p>
      </nav>
      <OverlayScrollbar :target="dirScroller" />
    </div>
  </aside>
</template>

<style scoped>
/*
 * 区块: 目录图标着色 · .dir-folder-icon（配合 .is-blue 等色调身份类）
 * 目录行的小文件夹图标按路径哈希取一个固定色相，不再跟行文字一起墨灰。
 * 删除这套配色时，模板里的 .dir-folder-icon + 色调 :class 与下面几条规则一起删。
 */
.dir-folder-icon {
  transition: color 0.14s ease;
}

.dir-folder-icon.is-blue {
  color: var(--ec-icon-blue);
}

.dir-folder-icon.is-violet {
  color: var(--ec-icon-violet);
}

.dir-folder-icon.is-teal {
  color: var(--ec-icon-teal);
}

.dir-folder-icon.is-amber {
  color: var(--ec-icon-amber);
}

.dir-folder-icon.is-orange {
  color: var(--ec-icon-orange);
}

.dir-folder-icon.is-pink {
  color: var(--ec-icon-pink);
}

.dir-folder-icon.is-cyan {
  color: var(--ec-icon-cyan);
}

/* 「新项目」的笔图标：用主色点缀侧栏顶部的唯一动作入口 */
.dir-new-icon {
  color: var(--ec-accent);
}

/* 分组折叠箭头：用紫色给分组层级一层视觉区分，不和目录行抢同一色系 */
.dir-group-chevron {
  color: var(--ec-icon-violet);
}

nav.drop-active {
  outline: 1px dashed var(--ec-accent);
  outline-offset: -4px;
  border-radius: var(--radius-sm);
}

.drop-hint {
  margin: 6px 4px;
  padding: 6px;
  border: 1px dashed color-mix(in srgb, var(--ec-accent) 55%, transparent);
  border-radius: var(--radius-sm);
  color: var(--ec-fg-muted);
  font-size: 11px;
  text-align: center;
}
</style>
