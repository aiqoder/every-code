<script setup lang="ts">
import { computed } from 'vue'
import type { Conversation } from '@/api/conversations'
import type { RunRecord, RunStatus } from '@/stores/runStore'
import { relativeDayLabel } from '@/lib/workspaceLabel'
import EditIcon from '@/components/icons/EditIcon.vue'
import TrashIcon from '@/components/icons/TrashIcon.vue'

/**
 * 详情面板里的「历史会话」视图：列出当前目录的全部会话。
 *
 * 和会话浮层是同一份数据、同一套行样式口径（日期 + 标题、运行绿点、悬停出
 * 重命名/删除），只是从浮层挪到面板里常驻，不需要锚点定位，也就不再自动收起。
 */
const props = defineProps<{
  /** 当前目录下的会话 */
  conversations: Conversation[]
  activeId: number | null
  /** 当前项目目录；空串表示还没建项目 */
  workspace: string
  /** 目录展示名，不给就取路径末段 */
  dirLabel?: string
  /** 会话 id → 运行记录：正在跑显示绿点，跑完留个点等用户点掉 */
  runs?: Record<number, RunRecord>
  loading?: boolean
  error?: string
}>()

const emit = defineEmits<{
  select: [id: number]
  rename: [id: number]
  remove: [id: number]
  /** 点掉跑完的提示，不删会话 */
  acknowledge: [id: number]
}>()

/** 列表按最近更新排在最前，和会话浮层口径一致。 */
const items = computed(() =>
  props.conversations
    .slice()
    .sort((a, b) =>
      (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
    )
)

const dirTitle = computed(
  () => props.dirLabel || (props.workspace || '').trim().split(/[\\/]/).filter(Boolean).pop() || ''
)

function runStatus(id: number): RunStatus | null {
  return props.runs?.[id]?.status ?? null
}

function runError(id: number): string {
  return props.runs?.[id]?.error || ''
}
</script>

<template>
  <div class="session-list flex h-full min-h-0 flex-col">
    <header class="flex h-9 shrink-0 items-center gap-2 px-3 text-[11px]">
      <span class="font-medium text-[var(--ec-fg)]">会话</span>
      <span class="min-w-0 flex-1 truncate text-[var(--ec-fg-muted)]" :title="workspace">
        {{ dirTitle || '新项目' }} · {{ items.length }}
      </span>
    </header>

    <div class="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
      <p v-if="loading" class="px-2 py-10 text-center text-xs text-[var(--ec-fg-muted)]">
        正在读取会话…
      </p>
      <p v-else-if="error" class="px-2 py-6 text-center text-xs text-[var(--ec-danger)]">
        {{ error }}
      </p>
      <p
        v-else-if="items.length === 0"
        class="px-2 py-10 text-center text-xs leading-5 text-[var(--ec-fg-muted)]"
      >
        这个项目还没有对话
      </p>
      <div
        v-for="item in items"
        :key="item.id"
        class="session-row group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5"
        :class="item.id === activeId ? 'is-active' : ''"
      >
        <!-- 运行中：绿点呼吸；跑完留绿点、失败留红点，点一下清掉提示 -->
        <span
          v-if="runStatus(item.id) === 'running'"
          class="run-pill shrink-0"
          title="正在执行"
          @click="emit('select', item.id)"
        >
          <span class="run-pill__dot" />
        </span>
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
          @click.stop="emit('acknowledge', item.id)"
        />
        <button
          type="button"
          class="min-w-0 flex-1 pr-12 text-left"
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
        <!-- 操作浮在行尾：悬停才显隐，不参与布局 -->
        <div
          class="absolute top-1/2 right-1 hidden -translate-y-1/2 items-center gap-0.5 group-hover:flex"
        >
          <button
            type="button"
            title="重命名"
            aria-label="重命名"
            class="grid h-6 w-6 place-items-center rounded-md bg-[var(--bg-elevated)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
            @click="emit('rename', item.id)"
          >
            <EditIcon class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="删除"
            aria-label="删除"
            class="grid h-6 w-6 place-items-center rounded-md bg-[var(--bg-elevated)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
            @click="emit('remove', item.id)"
          >
            <TrashIcon class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.session-row:hover {
  background: color-mix(in srgb, var(--ec-fg) 8%, transparent);
}

.session-row.is-active {
  background: color-mix(in srgb, var(--ec-accent) 14%, transparent);
}

/* 运行中的绿色圆点：呼吸动画，只占一个点，不挤标题 */
.run-pill {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: var(--ec-success);
  font-size: 11px;
  line-height: 1;
}

.run-pill__dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ec-success);
  animation: run-pulse 1.1s ease-in-out infinite;
}

@keyframes run-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

/* 跑完 / 失败的提示点：实心小圆，点掉后不再出现 */
.run-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 999px;
}

.run-dot--done {
  background: var(--ec-success);
}

.run-dot--failed {
  background: var(--ec-danger);
}
</style>

<style scoped>
/* 区块: 详情面板会话列表 · .session-list；删除整个列表时连这段规则一起删。 */
.session-list {
  min-height: 0;
}
</style>
