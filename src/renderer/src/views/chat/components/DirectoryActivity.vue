<script setup lang="ts">
import ClockIcon from '@/components/icons/ClockIcon.vue'
import TerminalIcon from '@/components/icons/TerminalIcon.vue'

/**
 * 目录下一级的活动条目：该目录的待办任务数、正在进行的会话、打开的终端。
 *
 * 只负责渲染与抛事件；数据由侧栏从 runBoard / runStore / terminalStore 汇总后传进来。
 * 三个来源都没有时整块不占位，目录行保持原来的高度。
 */
export interface DirActivityRun {
  conversationId: number
  title: string
}

export interface DirActivityTerminal {
  id: string
  title: string
  origin?: 'user' | 'ai' | 'ssh'
}

defineProps<{
  /** 该目录下待办任务（kind=daily）的条数，0 表示不显示这一行 */
  todos: number
  runs: DirActivityRun[]
  terminals: DirActivityTerminal[]
}>()

const emit = defineEmits<{
  openTodos: []
  openRun: [conversationId: number]
  openTerminal: [sessionId: string]
}>()
</script>

<template>
  <!-- 区块: 目录下一级活动（待办 / 进行中会话 / 终端）· .dir-activity -->
  <div v-if="todos > 0 || runs.length || terminals.length" class="dir-activity">
    <button
      v-if="todos > 0"
      type="button"
      class="dir-activity__row"
      title="打开该目录的待办任务"
      @click="emit('openTodos')"
    >
      <ClockIcon class="dir-activity__icon is-todo" />
      <span class="dir-activity__text">待办</span>
      <span class="dir-activity__count">{{ todos }}</span>
    </button>

    <button
      v-for="run in runs"
      :key="`run-${run.conversationId}`"
      type="button"
      class="dir-activity__row"
      :title="`正在执行：${run.title}`"
      @click="emit('openRun', run.conversationId)"
    >
      <span class="dir-activity__dot is-running" />
      <span class="dir-activity__text is-ellipsis">{{ run.title }}</span>
    </button>

    <button
      v-for="terminal in terminals"
      :key="`term-${terminal.id}`"
      type="button"
      class="dir-activity__row"
      :title="`打开终端：${terminal.title}`"
      @click="emit('openTerminal', terminal.id)"
    >
      <TerminalIcon class="dir-activity__icon is-terminal" />
      <span class="dir-activity__text is-ellipsis">{{ terminal.title }}</span>
      <span v-if="terminal.origin === 'ai'" class="dir-activity__badge">AI</span>
    </button>
  </div>
</template>

<style scoped>
/* 目录活动区块：删掉整块时，上面这段模板 + 这条规则一起删。 */
.dir-activity {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 1px 0 3px 26px;
}

.dir-activity__row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  padding: 0 6px 0 4px;
  color: var(--ec-fg-muted);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

.dir-activity__row:hover {
  background: color-mix(in srgb, var(--ec-fg) 8%, transparent);
  color: var(--ec-fg);
}

.dir-activity__icon {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
}

/* 待办时钟用琥珀色：和「待办数量」胶囊同一色系，扫一眼能认出这类条目 */
.dir-activity__icon.is-todo {
  color: var(--ec-icon-amber);
}

/* 终端图标用青绿色：和进行中会话的绿脉冲区分开，终端是"已开着"而不是"在跑" */
.dir-activity__icon.is-terminal {
  color: var(--ec-icon-teal);
}

.dir-activity__dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  margin: 0 3.5px;
  border-radius: 50%;
}

.dir-activity__dot.is-running {
  background: var(--ec-icon-green, var(--ec-success, #3ba55d));
  animation: dir-activity-pulse 1.1s ease-in-out infinite;
}

@keyframes dir-activity-pulse {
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

.dir-activity__text {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
}

.dir-activity__text.is-ellipsis {
  text-overflow: ellipsis;
}

.dir-activity__count {
  flex-shrink: 0;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ec-icon-amber) 16%, transparent);
  padding: 0 6px;
  color: var(--ec-icon-amber);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 16px;
}

.dir-activity__badge {
  flex-shrink: 0;
  border-radius: 3px;
  background: color-mix(in srgb, var(--ec-accent) 22%, transparent);
  padding: 0 3px;
  color: var(--ec-accent);
  font-size: 9px;
  font-weight: 700;
  line-height: 1.4;
}
</style>
