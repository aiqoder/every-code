<script setup lang="ts">
import { computed } from 'vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import ClockIcon from '@/components/icons/ClockIcon.vue'
import EditIcon from '@/components/icons/EditIcon.vue'
import PlayIcon from '@/components/icons/PlayIcon.vue'
import TrashIcon from '@/components/icons/TrashIcon.vue'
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
  <!-- 区块: 任务详情 · .task-detail -->
  <div class="task-detail flex min-h-0 flex-1 flex-col">
    <!-- 区块: 任务详情头 · .task-detail__header -->
    <header
      class="task-detail__header flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-4"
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

    <!-- 容器查询锚点：两栏按「详情区自身宽度」切，而不是按整个窗口宽度 -->
    <div class="task-detail__body @container flex min-h-0 flex-1 flex-col overflow-auto px-4 py-3">
      <!--
        两栏用容器查询：详情区被侧栏 / 详情面板挤窄时，lg: 仍按窗口算会强行并排，
        中文属性名被压成竖排。@3xl（48rem）以下一律单列堆叠。
      -->
      <div
        class="task-detail__grid mx-auto grid min-h-0 w-full max-w-5xl flex-1 grid-cols-1 gap-3 @3xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] @3xl:items-stretch"
      >
        <div class="flex min-h-0 min-w-0 flex-col gap-3">
          <section
            class="task-detail__card rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-4 py-3.5"
          >
            <dl class="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1.5 text-[13px]">
              <dt class="whitespace-nowrap text-[var(--ec-fg-muted)]">类别</dt>
              <dd>{{ isDaily ? '待办任务（手动执行）' : '定时任务（按计划执行）' }}</dd>
              <dt class="whitespace-nowrap text-[var(--ec-fg-muted)]">智能体</dt>
              <dd class="truncate">{{ task.agentName || '默认智能体' }}</dd>
              <template v-if="!isDaily">
                <dt class="whitespace-nowrap text-[var(--ec-fg-muted)]">计划</dt>
                <dd class="break-words">
                  {{ describeRule(task.rule) }}
                  <span v-if="validityLabel(task.rule)" class="text-xs text-[var(--ec-fg-muted)]">
                    · {{ validityLabel(task.rule) }}
                  </span>
                </dd>
                <dt class="whitespace-nowrap text-[var(--ec-fg-muted)]">下次运行</dt>
                <dd>
                  <template v-if="!task.enabled">已暂停</template>
                  <template v-else-if="task.nextRunAt">{{
                    formatDateTime(task.nextRunAt)
                  }}</template>
                  <template v-else>没有后续执行</template>
                </dd>
              </template>
              <dt class="whitespace-nowrap text-[var(--ec-fg-muted)]">创建于</dt>
              <dd class="tabular-nums">{{ formatDateTime(task.createdAt) }}</dd>
              <template v-if="task.lastRunAt">
                <dt class="whitespace-nowrap text-[var(--ec-fg-muted)]">上次运行</dt>
                <dd class="tabular-nums">{{ formatDateTime(task.lastRunAt) }}</dd>
              </template>
            </dl>
          </section>

          <section
            class="task-detail__card flex min-h-[8rem] flex-1 flex-col rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-4 py-3.5"
          >
            <p class="shrink-0 text-[11px] tracking-wide text-[var(--ec-fg-muted)]">提示词</p>
            <p
              class="mt-1.5 min-h-0 flex-1 overflow-auto text-[13px] leading-6 whitespace-pre-wrap select-text"
            >
              {{ task.prompt }}
            </p>
          </section>
        </div>

        <section
          class="task-detail__card flex min-h-[10rem] flex-1 flex-col rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-4 py-3.5"
        >
          <p class="shrink-0 text-[11px] tracking-wide text-[var(--ec-fg-muted)]">
            运行记录（{{ runs.length }}）
          </p>
          <div
            v-if="runs.length === 0"
            class="flex flex-1 flex-col items-center justify-center gap-1.5 text-center"
          >
            <ClockIcon class="h-5 w-5 text-[var(--ec-fg-muted)] opacity-40" />
            <p class="text-xs text-[var(--ec-fg-muted)]">还没有运行记录</p>
            <p class="text-[11px] text-[var(--ec-fg-muted)] opacity-60">
              {{
                isDaily
                  ? '点右上角运行按钮，手动执行一次'
                  : '到达计划时间后会自动执行，也可以手动运行'
              }}
            </p>
          </div>
          <ul v-else class="mt-1 flex min-h-0 flex-1 flex-col overflow-auto">
            <li
              v-for="item in runs.slice(0, 20)"
              :key="item.id"
              class="task-detail__run flex flex-col gap-1 border-b border-[var(--ec-border)] px-1 py-2 last:border-b-0"
            >
              <div class="flex min-w-0 items-center gap-2">
                <span
                  class="shrink-0 text-xs"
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
                <span class="shrink-0 text-[11px] tabular-nums text-[var(--ec-fg-muted)]">
                  {{ formatDateTime(item.startedAt) }}
                </span>
                <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">
                  {{ item.status === 'running' ? '进行中' : formatDuration(item.durationMs) }}
                </span>
                <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">
                  {{ item.trigger === 'manual' ? '手动' : '计划' }}
                </span>
                <span class="flex-1" />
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
                  :aria-label="
                    item.status === 'running' ? '正在运行，无法删除' : '删除这次运行记录'
                  "
                  @click="emit('remove-run', item)"
                >
                  <TrashIcon class="h-3.5 w-3.5" />
                </button>
              </div>
              <p
                v-if="item.error || item.summary"
                class="truncate text-[11px] leading-4"
                :class="item.error ? 'text-[var(--ec-danger)]' : 'text-[var(--ec-fg-muted)]'"
                :title="item.summary || item.error || ''"
              >
                {{ item.error || item.summary }}
              </p>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 区块: 任务详情 · .task-detail —— 列表右侧的详情整块，底色与 Git / 编辑器页签一致 */
.task-detail {
  background: var(--ec-canvas);
}

/* 区块: 任务详情头 · .task-detail__header —— 任务名 + 操作按钮，高度与页签栏对齐 */
.task-detail__header {
  background: var(--ec-canvas-subtle);
}

/* 区块: 任务详情卡片 · .task-detail__card —— 信息块统一圆角与留白 */
.task-detail__card {
  min-width: 0;
}

/* 信息栏里长期不换行的日期保持等宽数字，避免右缘参差 */
.task-detail__card .tabular-nums {
  font-variant-numeric: tabular-nums;
}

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

/* 悬停名称统一由全局 TooltipLayer 展示（见 components/ui/TooltipLayer.vue）。 */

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
