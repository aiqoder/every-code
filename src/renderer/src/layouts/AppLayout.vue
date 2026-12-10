<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import LoginDialog from '@/components/LoginDialog.vue'
import { routeWorkspaceId } from '@/api/workspaces'
import { writeRailScope } from '@/lib/railScope'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useDetailPanelStore } from '@/stores/detailPanelStore'
import { useTerminalStore } from '@/stores/terminalStore'
import { useRunBoardStore } from '@/stores/runBoardStore'
import { startScheduleRunner } from '@/views/schedules/runner'

const route = useRoute()
const session = useSessionStore()
const store = useWorkspaceStore()
const detailPanel = useDetailPanelStore()
const terminalStore = useTerminalStore()
const runBoard = useRunBoardStore()

const stopScheduleRunner = startScheduleRunner()
onUnmounted(stopScheduleRunner)

/**
 * 后台运行与终端的全局订阅。
 * 撤掉右下角胶囊后，侧栏目录下的「进行中会话 / 终端」直接消费这两份状态，
 * 启动与停止统一放这里，不随某个组件挂载卸载。
 */
onMounted(() => {
  terminalStore.init()
  runBoard.start()
})
onUnmounted(() => {
  runBoard.stop()
})

const WORKSPACE_ROUTES = new Set(['chat'])
const inWorkspace = computed(() => WORKSPACE_ROUTES.has(String(route.name)))

/** 停靠态详情面板占掉整个窗口最右侧的一条，主内容让出这段宽度。 */
const dockedWidth = computed(() => {
  if (String(route.name) !== 'chat') return 0
  if (!detailPanel.dockedVisible || detailPanel.poppedOut) return 0
  return detailPanel.width
})

/**
 * 一级分区 key：分组页面额外带上 workspaceId，切分组（或进未分组）时重挂载；
 * 页面自己消费 draft/conversation/run 参数时 key 不变，不会被打断。
 */
const viewKey = computed(() => {
  if (!inWorkspace.value) return String(route.name)
  return `${String(route.name)}:${routeWorkspaceId(route.query.workspaceId) ?? ''}`
})

/**
 * 记住最近停留的分组：撤掉主窗口后没有分组列表页，
 * 重开窗口或从能力中心切回来要能落回原来那个分组。
 */
watch(
  () => [route.name, route.query.workspaceId] as const,
  () => {
    if (inWorkspace.value) writeRailScope(routeWorkspaceId(route.query.workspaceId) ?? null)
  },
  { immediate: true }
)

/**
 * 登录身份变化时触发一次旧目录迁移。幂等与并发合并在 store.importLegacy 里，
 * 失败时 store.error 会保留，侧栏可以直接重试。
 */
watch(
  () => [session.loggedIn, session.apiBase, session.apiKey] as const,
  ([loggedIn]) => {
    if (!loggedIn) return
    void store.importLegacy().catch(() => undefined)
  },
  { immediate: true }
)
</script>

<template>
  <div class="relative flex h-full min-h-0 overflow-hidden">
    <!--
      侧栏和正文合成一张浮起的圆角卡片：外面留一圈外边距，
      右侧详情面板是另一张独立的卡片，两张之间留缝。
    -->
    <div
      class="relative flex min-h-0 min-w-0 flex-1 py-2 pr-1.5 pl-2"
      :style="{ marginRight: dockedWidth ? `${dockedWidth}px` : '0px' }"
    >
      <div
        class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)]"
      >
        <router-view :key="viewKey" />
      </div>
    </div>
    <LoginDialog />
  </div>
</template>
