<script setup lang="ts">
import { computed } from 'vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import EditIcon from '@/views/chat/components/icons/EditIcon.vue'
import PlayIcon from '@/views/chat/components/icons/PlayIcon.vue'
import TrashIcon from '@/views/chat/components/icons/TrashIcon.vue'
import {
  describeRule,
  formatDateTime,
  formatDuration,
  runStatusLabel,
  validityLabel,
  type ScheduleRun,
  type ScheduledTask
} from '@shared/schedule'

const props = defineProps<{
  task: ScheduledTask
  runs: ScheduleRun[]
  /** 手动运行已发起、尚未结束。 */
  pending?: boolean
}>()

const emit = defineEmits<{
  run: []
  stop: [runId: string | null]
  edit: []
  remove: []
  toggle: [enabled: boolean]
  'open-run': [run: ScheduleRun]
  'remove-run': [run: ScheduleRun]
  refresh: []
}>()

const isDaily = props.task.kind === 'daily'

/** 服务端仍在进行中的运行记录。运行状态完全以服务端为准。 */
const activeRun = computed(() => props.runs.find((item) => item.status === 'running') || null)

const active = computed(() => Boolean(activeRun.value) || props.task.lastStatus === 'running')
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header
      class="window-drag flex h-12 shrink-0 items-center gap-3 border-b border-[var(--ec-border)] px-5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-semibold">{{ task.name }}</p>
      </div>
      <button
        v-if="pending"
        type="button"
        class="act"
        data-tip="正在启动"
        disabled
        aria-busy="true"
        aria-label="正在启动"
      >
        <span class="spinner" aria-hidden="true" />
      </button>
      <button
        v-else-if="active"
        type="button"
        class="act stop"
        data-tip="停止"
        aria-label="停止这次运行"
        @click="emit('stop', activeRun ? activeRun.id : null)"
      >
        <span class="stop-mark" aria-hidden="true" />
      </button>
      <button
        v-else
        type="button"
        class="act primary"
        data-tip="运行"
        aria-label="运行"
        @click="emit('run')"
      >
        <PlayIcon class="h-4 w-4" />
      </button>
      <button type="button" class="act" data-tip="编辑" aria-label="编辑" @click="emit('edit')">
        <EditIcon class="h-4 w-4" />
      </button>
      <button
        type="button"
        class="act danger"
        data-tip="删除"
        aria-label="删除"
        @click="emit('remove')"
      >
        <TrashIcon class="h-4 w-4" />
      </button>
      <UiSwitch
        v-if="!isDaily"
        size="small"
        :value="task.enabled"
        :aria-label="task.enabled ? '暂停' : '开启'"
        @update:value="emit('toggle', $event)"
      />
    </header>

    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <div class="mx-auto flex max-w-3xl flex-col gap-4">
        <section class="rounded-md border border-[var(--ec-border)] ec-skin-raised px-4 py-3">
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt class="text-[var(--ec-fg-muted)]">类别</dt>
            <dd>{{ isDaily ? '日常任务（手动执行）' : '定时任务（按计划执行）' }}</dd>
            <dt class="text-[var(--ec-fg-muted)]">智能体</dt>
            <dd>{{ task.agentName || '未命名智能体' }}</dd>
            <template v-if="!isDaily">
              <dt class="text-[var(--ec-fg-muted)]">计划</dt>
              <dd>
                {{ describeRule(task.rule) }}
                <span v-if="validityLabel(task.rule)" class="text-xs text-[var(--ec-fg-muted)]">
                  · {{ validityLabel(task.rule) }}
                </span>
              </dd>
              <dt class="text-[var(--ec-fg-muted)]">下次运行</dt>
              <dd>
                <template v-if="!task.enabled">已暂停</template>
                <template v-else-if="task.nextRunAt">{{ formatDateTime(task.nextRunAt) }}</template>
                <template v-else>没有后续执行</template>
              </dd>
            </template>
          </dl>
        </section>

        <section>
          <p class="text-xs tracking-wide text-[var(--ec-fg-muted)]">提示词</p>
          <p
            class="mt-1 rounded-md border border-[var(--ec-border)] ec-skin-raised px-4 py-3 text-sm leading-6 whitespace-pre-wrap"
          >
            {{ task.prompt }}
          </p>
        </section>

        <section>
          <p class="text-xs tracking-wide text-[var(--ec-fg-muted)]">
            运行记录（{{ runs.length }}）
          </p>
          <p v-if="runs.length === 0" class="mt-2 text-xs text-[var(--ec-fg-muted)]">
            还没有运行记录。
          </p>
          <ul v-else class="mt-1 flex flex-col">
            <li
              v-for="item in runs.slice(0, 20)"
              :key="item.id"
              class="flex items-center gap-3 border-b border-[var(--ec-border)] px-1 py-2 last:border-b-0"
            >
              <span
                class="w-16 shrink-0 text-xs"
                :class="
                  item.status === 'failed'
                    ? 'text-[var(--ec-danger)]'
                    : item.status === 'success'
                      ? 'text-[var(--ec-success)]'
                      : item.status === 'waiting'
                        ? 'text-[var(--ec-attention)]'
                        : 'text-[var(--ec-accent)]'
                "
              >
                {{ runStatusLabel(item.status) }}
              </span>
              <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">
                {{ formatDateTime(item.startedAt) }}
              </span>
              <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">
                {{ item.status === 'running' ? '进行中' : formatDuration(item.durationMs) }}
              </span>
              <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">
                {{ item.trigger === 'manual' ? '手动' : '计划' }}
              </span>
              <span
                class="min-w-0 flex-1 truncate text-xs text-[var(--ec-fg-muted)]"
                :title="item.summary || item.error || ''"
              >
                {{ item.error || item.summary || '' }}
              </span>
              <button
                type="button"
                class="bar shrink-0"
                title="查看运行详情"
                @click="emit('open-run', item)"
              >
                详情
              </button>
              <button
                type="button"
                class="del shrink-0"
                :disabled="item.status === 'running'"
                :data-tip="item.status === 'running' ? '正在运行，无法删除' : '删除记录'"
                :aria-label="item.status === 'running' ? '正在运行，无法删除' : '删除这次运行记录'"
                @click="emit('remove-run', item)"
              >
                <TrashIcon class="h-3.5 w-3.5" />
              </button>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bar {
  border-radius: 0.375rem;
  padding: 0.25rem 0.5rem;
  font-size: var(--ec-text-meta);
  color: var(--ec-fg-muted);
}

.bar:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ec-fg) 8%, transparent);
  color: var(--ec-fg);
}

/* 运行记录行末的删除图标：平时弱化，悬停变红。 */
.del {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  box-sizing: border-box;
  border-radius: 6px;
  color: var(--ec-fg-muted);
  cursor: pointer;
  transition:
    background 0.12s,
    color 0.12s;
}

.del:hover {
  background: color-mix(in srgb, var(--ec-danger) 14%, transparent);
  color: var(--ec-danger);
}

.del:disabled {
  opacity: 0.35;
  cursor: default;
}

.del:disabled:hover {
  background: transparent;
  color: var(--ec-fg-muted);
}

.del:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: 2px;
}

/* 工具栏图标按钮：常显边框，比纯文字按钮更显眼。 */
.act {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  box-sizing: border-box;
  border: 1px solid var(--ec-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--ec-fg) 4%, transparent);
  color: var(--ec-fg-muted);
  cursor: pointer;
  transition:
    background 0.12s,
    border-color 0.12s,
    color 0.12s;
}

/* 悬停时在按钮下方显示名称。窗口是拖拽区，提示层只做展示，不接收鼠标。 */
[data-tip]::after {
  content: attr(data-tip);
  position: absolute;
  top: calc(100% + 6px);
  left: 50%;
  z-index: 4000;
  padding: 4px 8px;
  border: 1px solid var(--ec-border);
  border-radius: 6px;
  background: var(--ec-canvas-subtle);
  box-shadow: var(--shadow);
  color: var(--ec-fg);
  font-size: var(--ec-text-meta);
  line-height: 1.3;
  white-space: nowrap;
  opacity: 0;
  transform: translate(-50%, -2px);
  pointer-events: none;
  transition:
    opacity 0.12s,
    transform 0.12s;
}

[data-tip]:hover::after,
[data-tip]:focus-visible::after {
  opacity: 1;
  transform: translate(-50%, 0);
  transition-delay: 0.3s;
}

.act:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--ec-fg) 28%, transparent);
  background: color-mix(in srgb, var(--ec-fg) 10%, transparent);
  color: var(--ec-fg);
}

.act:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: 2px;
}

.act:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 运行是主操作，用强调色实心按钮。 */
.act.primary {
  border-color: var(--ec-accent);
  background: var(--ec-accent);
  color: var(--ec-on-accent);
}

.act.primary:hover:not(:disabled) {
  border-color: var(--accent-hover);
  background: var(--accent-hover);
  color: var(--ec-on-accent);
}

.act.danger:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--ec-danger) 45%, transparent);
  background: color-mix(in srgb, var(--ec-danger) 14%, transparent);
  color: var(--ec-danger);
}

.act.stop {
  border-color: color-mix(in srgb, var(--ec-danger) 45%, transparent);
  color: var(--ec-danger);
}

.stop-mark {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: currentColor;
}

.act[aria-busy='true'] {
  opacity: 0.7;
}

.spinner {
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: task-spin 0.7s linear infinite;
}

@keyframes task-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
