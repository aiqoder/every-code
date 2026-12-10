<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import TerminalPanel from '@/components/terminal/TerminalPanel.vue'

/**
 * 终端标签：面板里的一个 tab 对应主进程的一个 pty。
 *
 * 与 TerminalPopover 同源（都复用 TerminalPanel），区别是不再是一个气泡里的多页签，
 * 而是面板标签栏里的一个标签。这里只显示「这一个」会话——多终端在面板标签栏
 * 里各占一个标签，比“标签套标签”更直观。
 *
 * 切换面板标签不杀进程：组件卸载只断开监听，pty 留在主进程里，
 * 下次激活时 TerminalPanel 重新 attach 并回放历史输出。
 */
const props = defineProps<{
  /** 主进程会话 id */
  sessionId: string
  cwd: string
  readonly?: boolean
  /** 当前面板标签是否激活：只有激活时才把焦点交给终端，避免后台标签抢焦点 */
  active?: boolean
}>()

const emit = defineEmits<{ exit: [code: number] }>()

const panel = ref<InstanceType<typeof TerminalPanel> | null>(null)

/** 切到这个标签时再 refit：refit 会顺带聚焦，后台标签不能在挂载时抢焦点。 */
watch(
  () => [props.active, props.sessionId] as const,
  async ([active]) => {
    if (!active) return
    await nextTick()
    panel.value?.refit()
  },
  { immediate: true }
)

function onExit(code: number): void {
  emit('exit', code)
}
</script>

<template>
  <!-- 终端整块铺满标签页：标题栏（终端 / 清屏）已撤掉，不再占高度 -->
  <div class="h-full min-h-0 overflow-hidden" style="position: relative">
    <TerminalPanel
      ref="panel"
      :session-id="sessionId"
      :cwd="cwd"
      :readonly="readonly"
      @exit="onExit"
    />
  </div>
</template>
