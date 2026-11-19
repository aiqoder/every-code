<script setup lang="ts">
import { computed } from 'vue'
import type { Conversation } from '@/api/conversations'
import type { SocketStatus } from '@/lib/clientSocket'
import { relativeDayLabel } from '@/lib/workspaceLabel'
import PlusIcon from './icons/PlusIcon.vue'
import FolderIcon from './icons/FolderIcon.vue'
import TrashIcon from './icons/TrashIcon.vue'
import EditIcon from './icons/EditIcon.vue'

const props = defineProps<{
  conversations: Conversation[]
  activeId: number | null
  socketStatus: SocketStatus
  workspace: string
  workspaceId?: number
  /** 系统默认目录路径，显示为「默认目录」 */
  defaultWorkspace?: string
}>()

const emit = defineEmits<{
  select: [id: number]
  create: []
  rename: [id: number]
  remove: [id: number]
}>()

/** 旧会话没有记录目录时，视为使用默认目录。 */
function workspaceKey(value: string | undefined): string {
  return (value || '').trim() || (props.defaultWorkspace || '').trim()
}

/** 空间归属以服务端 ID 为准；旧页面仍兼容按目录展示。 */
const items = computed(() =>
  props.conversations
    .filter((item) =>
      props.workspaceId !== undefined
        ? item.workspaceId === props.workspaceId
        : workspaceKey(item.workspace) === workspaceKey(props.workspace)
    )
    .slice()
    .sort((a, b) =>
      (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
    )
)

const statusText: Record<SocketStatus, string> = {
  idle: '未连接',
  connecting: '连接中',
  open: '已接通',
  closed: '已断开'
}
</script>

<template>
  <aside class="ec-list flex w-[248px] shrink-0 flex-col border-l border-[var(--ec-border)]">
    <header class="window-drag flex h-12 shrink-0 items-center gap-2 px-3.5">
      <h2 class="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight" title="会话">
        会话
      </h2>
      <button
        type="button"
        title="在当前目录新建对话"
        aria-label="在当前目录新建对话"
        class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
        @click="emit('create')"
      >
        <PlusIcon class="h-4 w-4" />
      </button>
    </header>

    <div class="min-h-0 flex-1 overflow-auto px-2 pb-2">
      <p
        v-if="items.length === 0"
        class="px-2 py-8 text-center text-xs leading-5 text-[var(--ec-fg-muted)]"
      >
        还没有对话<br />点右上角开始
      </p>
      <div
        v-for="item in items"
        :key="item.id"
        class="conv-row group flex w-full items-center gap-2 rounded-md px-2 py-1.5"
        :class="item.id === activeId ? 'is-active' : ''"
      >
        <button
          type="button"
          class="conv-hit min-w-0 flex-1 text-left"
          :title="item.title || '未命名对话'"
          @click="emit('select', item.id)"
        >
          <span
            class="block truncate text-sm"
            :class="
              item.id === activeId ? 'font-medium text-[var(--ec-fg)]' : 'text-[var(--ec-fg-muted)]'
            "
          >
            {{ item.title || '未命名对话' }}
          </span>
          <span class="mt-0.5 block truncate text-[11px] text-[var(--ec-fg-muted)]">
            {{ relativeDayLabel(item.updatedAt || item.createdAt) || '最近' }}
          </span>
        </button>
        <button
          type="button"
          title="重命名"
          aria-label="重命名"
          class="conv-hit hidden h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] group-hover:grid hover:text-[var(--ec-fg)]"
          @click="emit('rename', item.id)"
        >
          <EditIcon class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="删除"
          aria-label="删除"
          class="conv-hit hidden h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] group-hover:grid hover:text-[var(--ec-danger)]"
          @click="emit('remove', item.id)"
        >
          <TrashIcon class="h-3.5 w-3.5" />
        </button>
      </div>
    </div>

    <footer class="shrink-0 border-t border-[var(--ec-border)] px-3.5 py-2">
      <div
        class="flex items-center gap-1.5 text-[11px] text-[var(--ec-fg-muted)]"
        :title="workspace"
      >
        <span
          class="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
          :class="socketStatus === 'open' ? 'bg-[var(--ec-success)]' : 'bg-[var(--ec-fg-muted)]'"
        />
        <FolderIcon class="h-3 w-3 shrink-0" />
        <span class="min-w-0 flex-1 truncate">{{ statusText[socketStatus] }}</span>
        <span class="shrink-0">{{ items.length }} 个</span>
      </div>
    </footer>
  </aside>
</template>

<style scoped>
.conv-row:hover {
  background: color-mix(in srgb, var(--ec-fg) 8%, transparent);
}

.conv-row.is-active {
  background: color-mix(in srgb, var(--ec-accent) 14%, transparent);
}

.conv-row.is-active .conv-hit {
  color: var(--ec-fg);
}
</style>
