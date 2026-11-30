<script setup lang="ts">
import { computed } from 'vue'
import type { Conversation } from '@/api/conversations'
import type { SocketStatus } from '@/lib/clientSocket'
import type { RunRecord, RunStatus } from '@/stores/runStore'
import { relativeDayLabel } from '@/lib/workspaceLabel'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import TrashIcon from '@/components/icons/TrashIcon.vue'
import EditIcon from '@/components/icons/EditIcon.vue'

const props = defineProps<{
  conversations: Conversation[]
  activeId: number | null
  socketStatus: SocketStatus
  workspace: string
  workspaceId?: number
  /** 系统默认目录路径，显示为「默认目录」 */
  defaultWorkspace?: string
  /** 各会话的运行状态：正在跑的显示绿色 loading，跑完的留一个绿点等用户点掉 */
  runs?: Record<number, RunRecord>
}>()

const emit = defineEmits<{
  select: [id: number]
  create: []
  rename: [id: number]
  remove: [id: number]
  /** 点掉跑完的提示，不删会话 */
  acknowledge: [id: number]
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

/** 这条会话的运行状态；空闲会话返回 null，不占位。 */
function runStatus(id: number): RunStatus | null {
  return props.runs?.[id]?.status ?? null
}

function runError(id: number): string {
  return props.runs?.[id]?.error || ''
}

/** 绿点/红点只是提示，点一下就清掉；真正的会话内容还在列表里。 */
function acknowledge(id: number): void {
  emit('acknowledge', id)
}
</script>

<template>
  <aside class="ec-list flex w-[248px] shrink-0 flex-col border-l border-[var(--ec-border)]">
    <header class="window-drag flex h-12 shrink-0 items-center gap-2 px-3">
      <h1 class="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">会话</h1>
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
        class="conv-row group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5"
        :class="item.id === activeId ? 'is-active' : ''"
      >
        <!-- 运行中：绿色圆点呼吸，跟着这一行一起显示，切走也还在 -->
        <span
          v-if="runStatus(item.id) === 'running'"
          class="run-pill shrink-0"
          title="正在执行"
          @click="emit('select', item.id)"
        >
          <span class="run-pill__dot" />
        </span>
        <!-- 跑完了：绿点；失败留红点。点一下这条提示就消失 -->
        <button
          v-else-if="runStatus(item.id) === 'done' || runStatus(item.id) === 'failed'"
          type="button"
          class="run-dot shrink-0"
          :class="runStatus(item.id) === 'done' ? 'run-dot--done' : 'run-dot--failed'"
          :title="
            runStatus(item.id) === 'done'
              ? '这个会话跑完了，点一下清掉提示'
              : runError(item.id) || '这个会话执行失败，点一下清掉提示'
          "
          :aria-label="runStatus(item.id) === 'done' ? '跑完提示' : '失败提示'"
          @click.stop="acknowledge(item.id)"
        />
        <button
          type="button"
          class="conv-hit min-w-0 flex-1 pr-12 text-left"
          :title="item.title || '未命名对话'"
          @click="emit('select', item.id)"
        >
          <span class="flex min-w-0 items-baseline gap-1.5">
            <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">
              {{ relativeDayLabel(item.updatedAt || item.createdAt) || '最近' }}
            </span>
            <span
              class="min-w-0 truncate text-sm"
              :class="
                item.id === activeId
                  ? 'font-medium text-[var(--ec-fg)]'
                  : 'text-[var(--ec-fg-muted)]'
              "
            >
              {{ item.title || '未命名对话' }}
            </span>
          </span>
        </button>
        <!-- 操作按钮浮在行尾：悬停只显隐，不参与布局，标题不会被挤动 -->
        <div
          class="absolute top-1/2 right-1 hidden -translate-y-1/2 items-center gap-0.5 group-hover:flex"
        >
          <button
            type="button"
            title="重命名"
            aria-label="重命名"
            class="conv-hit grid h-6 w-6 place-items-center rounded-md bg-[var(--ec-list)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
            @click="emit('rename', item.id)"
          >
            <EditIcon class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="删除"
            aria-label="删除"
            class="conv-hit grid h-6 w-6 place-items-center rounded-md bg-[var(--ec-list)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
            @click="emit('remove', item.id)"
          >
            <TrashIcon class="h-3.5 w-3.5" />
          </button>
        </div>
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
  transition: none;
}

.conv-row.is-active {
  background: color-mix(in srgb, var(--ec-accent) 14%, transparent);
}

.conv-row.is-active .conv-hit {
  color: var(--ec-fg);
}

/* 运行中的绿色圆点：呼吸动画，只占一个点，不挤标题 */
.run-pill {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: var(--ec-success, #2da44e);
  font-size: 11px;
  line-height: 1;
}

.run-pill__dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ec-success, #2da44e);
  animation: run-pulse 1.1s ease-in-out infinite;
}

@keyframes run-pulse {
  0%,
  100% {
    opacity: 0.35;
    transform: scale(0.8);
  }
  50% {
    opacity: 1;
    transform: scale(1);
  }
}

/* 跑完的绿点（失败用红点，原因放 tooltip）：点一下就 acknowledge，只清提示不删会话 */
.run-dot--done {
  background: var(--ec-success, #2da44e);
}

.run-dot--failed {
  background: var(--ec-danger, #d1242f);
}

.run-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border: 0;
  border-radius: 999px;
  padding: 0;
  cursor: pointer;
  background: var(--ec-success, #2da44e);
}

.run-dot:hover {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ec-success) 22%, transparent);
}
</style>
