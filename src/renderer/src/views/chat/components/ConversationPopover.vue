<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import type { Conversation } from '@/api/conversations'
import type { RunRecord, RunStatus } from '@/stores/runStore'
import { relativeDayLabel } from '@/lib/workspaceLabel'
import { useAnchoredPop } from '@/components/ui/useAnchoredPop'
import TrashIcon from '@/components/icons/TrashIcon.vue'
import EditIcon from '@/components/icons/EditIcon.vue'

/**
 * 会话浮层：从聊天页工具条的历史图标下方展开，列出当前目录的全部会话。
 *
 * 取代原来的右侧会话侧栏——会话切换是低频动作，常驻一栏会一直占着宽度。
 * 定位走 useAnchoredPop：工具条按钮在右上角，浮层默认贴图标右下沿展开，
 * 空间不足时自动往左 / 往上翻，超出窗口也会被夹回来。
 */
const props = defineProps<{
  show: boolean
  /** 锚点元素：工具条上的历史图标按钮 */
  anchor: HTMLElement | null
  /** 当前目录下的会话 */
  conversations: Conversation[]
  activeId: number | null
  workspace: string
  /** 系统默认目录路径，显示为「默认目录」 */
  defaultWorkspace?: string
  /** 会话 id → 运行记录：正在跑显示绿点，跑完留个点等用户点掉 */
  runs?: Record<number, RunRecord>
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  select: [id: number]
  rename: [id: number]
  remove: [id: number]
  /** 点掉跑完的提示，不删会话 */
  acknowledge: [id: number]
}>()

const popRef = ref<HTMLElement | null>(null)
const anchorRef = computed(() => props.anchor)
const showRef = computed({
  get: () => props.show,
  set: (value: boolean) => emit('update:show', value)
})

const { style, prepare } = useAnchoredPop(showRef, anchorRef, popRef, () => false, {
  maxWidth: 340,
  maxHeight: 460,
  zIndex: 4200
})

// 展开前先算好位置，避免首帧出现在左上角再跳过来。
watch(
  () => props.show,
  (value) => {
    if (value) prepare()
  },
  { flush: 'pre' }
)

onClickOutside(
  popRef,
  () => {
    if (props.show) showRef.value = false
  },
  { ignore: [anchorRef] }
)

/** 列表按最近更新排在最前，和侧栏时代的口径一致。 */
const items = computed(() =>
  props.conversations
    .slice()
    .sort((a, b) =>
      (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
    )
)

const dirLabel = computed(() =>
  ((props.workspace || '').trim() || (props.defaultWorkspace || '').trim() || '')
    .split(/[\\/]/)
    .pop()
)

function runStatus(id: number): RunStatus | null {
  return props.runs?.[id]?.status ?? null
}

function runError(id: number): string {
  return props.runs?.[id]?.error || ''
}

function select(id: number): void {
  emit('select', id)
  showRef.value = false
}

function rename(id: number): void {
  emit('rename', id)
  showRef.value = false
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      ref="popRef"
      class="conv-pop"
      :style="style"
      role="dialog"
      aria-label="会话列表"
      @pointerdown.stop
    >
      <header class="conv-pop__head flex h-10 shrink-0 items-center gap-2 px-3">
        <span class="text-xs font-semibold text-[var(--ec-fg)]">会话</span>
        <span
          class="min-w-0 flex-1 truncate text-[11px] text-[var(--ec-fg-muted)]"
          :title="workspace"
        >
          {{ dirLabel || '默认目录' }} · {{ items.length }}
        </span>
      </header>

      <div class="conv-pop__list min-h-0 flex-1 overflow-auto px-1.5 pb-1.5">
        <p
          v-if="items.length === 0"
          class="px-2 py-8 text-center text-xs leading-5 text-[var(--ec-fg-muted)]"
        >
          当前目录还没有对话
        </p>
        <div
          v-for="item in items"
          :key="item.id"
          class="conv-row group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5"
          :class="item.id === activeId ? 'is-active' : ''"
        >
          <!-- 运行中：绿点呼吸；跑完留绿点、失败留红点，点一下清掉提示 -->
          <span
            v-if="runStatus(item.id) === 'running'"
            class="run-pill shrink-0"
            title="正在执行"
            @click="select(item.id)"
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
            class="conv-hit min-w-0 flex-1 pr-12 text-left"
            :title="item.title || '未命名对话'"
            @click="select(item.id)"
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
              class="conv-hit grid h-6 w-6 place-items-center rounded-md bg-[var(--bg-elevated)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
              @click="rename(item.id)"
            >
              <EditIcon class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="删除"
              aria-label="删除"
              class="conv-hit grid h-6 w-6 place-items-center rounded-md bg-[var(--bg-elevated)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
              @click="emit('remove', item.id)"
            >
              <TrashIcon class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.conv-pop {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 260px;
  height: 380px;
  overflow: hidden;
  border: 1px solid var(--ec-border);
  border-radius: var(--radius);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
  color: var(--ec-fg);
  -webkit-app-region: no-drag;
}

.conv-pop__list {
  border-top: 1px solid var(--ec-border);
}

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
    opacity: 0.35;
    transform: scale(0.8);
  }
  50% {
    opacity: 1;
    transform: scale(1);
  }
}

.run-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border: 0;
  border-radius: 999px;
  padding: 0;
  cursor: pointer;
  background: var(--ec-success);
}

.run-dot--done {
  background: var(--ec-success);
}

.run-dot--failed {
  background: var(--ec-danger);
}

.run-dot:hover {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ec-success) 22%, transparent);
}
</style>
