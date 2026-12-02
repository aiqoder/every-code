<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { folderLabel } from '@/lib/workspaceLabel'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import FolderPlusIcon from '@/components/icons/FolderPlusIcon.vue'
import MoreIcon from '@/components/icons/MoreIcon.vue'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import ChevronRightIcon from '@/components/icons/ChevronRightIcon.vue'
import UiMenu from '@/components/ui/UiMenu.vue'
import type { MenuOption } from '@/components/ui/types'

/** 一个分组（= 重命名后的工作空间），只是一组目录的容器。 */
export interface DirectoryGroup {
  id: number
  name: string
  directories: string[]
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
}>()

const emit = defineEmits<{
  /** 在当前目录新建对话 */
  create: []
  select: [path: string]
  /** 双击目录（图标或名称）：在系统文件管理器中打开源文件夹 */
  open: [path: string]
  /** 编辑该目录（改名，不切换当前目录） */
  edit: [path: string]
  /** 打开文件夹选择器，把目录加入分组 */
  addDirectory: []
  /** 把拖入的文件夹加入分组 */
  addFolder: [path: string]
  /** 从所在分组移除目录（不删本机文件） */
  dropDirectory: [path: string]
  /** 新增分组 */
  addGroup: []
  /** 把目录移到某个分组；groupId 为 null 表示移到未分组 */
  moveDirectory: [path: string, groupId: number | null, fromGroupId: number | null]
}>()

const activePath = computed(() => props.workspace.trim())

/** 折叠的分组 id；默认展开，用户点 header 可折叠。 */
const collapsed = reactive(new Set<number>())
function toggleGroup(id: number): void {
  if (collapsed.has(id)) collapsed.delete(id)
  else collapsed.add(id)
}

function label(path: string): string {
  return folderLabel(path, '', (props.workspaceNames || {})[path] || '')
}

/** 目录操作菜单：编辑、移动到分组（其余分组 + 未分组）、移出目录。 */
function actionOptions(fromGroupId: number | null): MenuOption[] {
  const items: MenuOption[] = [{ label: '编辑目录', key: 'edit' }]
  const targets = props.groups
    .filter((group) => group.id !== fromGroupId)
    .map((group) => ({ label: group.name || `分组 #${group.id}`, key: `g:${group.id}` }))
  // 有其它分组可去、或当前在分组内可移回未分组时，才展示「移动到分组」。
  if (targets.length || fromGroupId !== null) {
    items.push({ type: 'divider', key: 'd-move' })
    for (const target of targets) items.push(target)
    if (fromGroupId !== null) items.push({ label: '未分组', key: 'none' })
  }
  items.push({ type: 'divider', key: 'd-remove' })
  items.push({ label: '移出目录', key: 'drop', danger: true })
  return items
}

function onAction(path: string, fromGroupId: number | null, key: string | number): void {
  if (key === 'edit') {
    emit('edit', path)
    return
  }
  if (key === 'drop') {
    emit('dropDirectory', path)
    return
  }
  if (typeof key === 'string' && key.startsWith('g:')) {
    emit('moveDirectory', path, Number(key.slice(2)), fromGroupId)
    return
  }
  if (key === 'none') emit('moveDirectory', path, null, fromGroupId)
}

/** 双击目录：在系统文件管理器中打开源文件夹（没有真实路径的兜底行不响应）。 */
function onOpenFolder(path: string): void {
  const target = (path || '').trim()
  if (!target) return
  emit('open', target)
}

const dragging = ref(false)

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
  () => props.groups.length > 0 || props.ungrouped.length > 0 || Boolean(activePath.value)
)
</script>

<template>
  <aside class="ec-list flex w-[196px] shrink-0 flex-col border-r border-[var(--ec-border)]">
    <div class="flex shrink-0 flex-col gap-1 px-2 pt-2 pb-1">
      <button
        type="button"
        title="在当前目录新建对话"
        class="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs text-[var(--ec-fg)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        @click="emit('create')"
      >
        <PlusIcon class="h-4 w-4 shrink-0" />
        新建对话
      </button>
      <button
        type="button"
        title="把目录加入分组"
        class="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs text-[var(--ec-fg)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        @click="emit('addDirectory')"
      >
        <FolderPlusIcon class="h-4 w-4 shrink-0" />
        新建目录
      </button>
    </div>

    <header class="window-drag flex h-10 shrink-0 items-center gap-1 px-3.5">
      <h1
        class="min-w-0 flex-1 truncate text-xs font-semibold tracking-tight text-[var(--ec-fg-muted)]"
      >
        目录
      </h1>
      <button
        type="button"
        title="新增分组"
        aria-label="新增分组"
        class="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] hover:text-[var(--ec-fg)]"
        @click="emit('addGroup')"
      >
        <PlusIcon class="h-3.5 w-3.5" />
      </button>
    </header>

    <nav
      class="dir-list min-h-0 flex-1 overflow-auto px-2 pb-2"
      :class="dragging ? 'drop-active' : ''"
      aria-label="目录"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <p v-if="!hasAnything" class="px-2 py-2 text-xs text-[var(--ec-fg-muted)]">
        还没有目录，点上方「新增分组」或「新建目录」开始
      </p>

      <!-- 有分组的目录：按分组折叠 -->
      <section v-for="group in groups" :key="group.id" class="mb-1">
        <button
          type="button"
          class="group-head flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-[11px] font-medium text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)] hover:text-[var(--ec-fg)]"
          :aria-expanded="!collapsed.has(group.id)"
          :title="group.name"
          @click="toggleGroup(group.id)"
        >
          <ChevronRightIcon
            class="h-3 w-3 shrink-0 transition-transform"
            :class="collapsed.has(group.id) ? '' : 'rotate-90'"
          />
          <span class="min-w-0 flex-1 truncate">{{ group.name || `分组 #${group.id}` }}</span>
        </button>

        <div v-if="!collapsed.has(group.id)">
          <div
            v-for="path in group.directories"
            :key="path"
            class="group/folder flex items-center gap-0.5 rounded-md"
            :class="
              activePath === path
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]'
                : 'hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]'
            "
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pr-2 pl-2 text-left"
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
              <FolderIcon class="h-3.5 w-3.5 shrink-0" title="双击打开源文件夹" />
              <span class="min-w-0 flex-1">
                <span
                  class="block truncate text-sm text-[var(--ec-fg)]"
                  :class="activePath === path ? 'font-medium' : ''"
                >
                  {{ label(path) }}
                </span>
              </span>
            </button>
            <UiMenu
              class="hidden shrink-0 group-hover/folder:inline-flex"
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
      </section>

      <!-- 未分组目录：直接平铺，不再套「未分组」标题 -->
      <div v-if="ungrouped.length" class="mb-1">
        <div
          v-for="path in ungrouped"
          :key="path"
          class="group/folder flex items-center gap-0.5 rounded-md"
          :class="
            activePath === path
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]'
              : 'hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]'
          "
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pr-2 pl-2 text-left"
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
            <FolderIcon class="h-3.5 w-3.5 shrink-0" title="双击打开源文件夹" />
            <span class="min-w-0 flex-1">
              <span
                class="block truncate text-sm text-[var(--ec-fg)]"
                :class="activePath === path ? 'font-medium' : ''"
              >
                {{ label(path) }}
              </span>
            </span>
          </button>
          <UiMenu
            class="hidden shrink-0 group-hover/folder:inline-flex"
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

      <p v-if="dragging" class="drop-hint">松开即可把文件夹加入分组</p>
    </nav>
  </aside>
</template>

<style scoped>
/* 目录区滚动条：平时透明，鼠标移入才浮现，且用细窄的圆角滑块，尽量不抢戏。 */
.dir-list::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.dir-list::-webkit-scrollbar-track {
  background: transparent;
}

.dir-list::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: transparent;
}

.dir-list:hover::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--ec-fg) 16%, transparent);
}

.dir-list::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--ec-fg) 28%, transparent);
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
