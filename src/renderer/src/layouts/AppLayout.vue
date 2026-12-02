<script setup lang="ts">
import { computed, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import LoginDialog from '@/components/LoginDialog.vue'
import TopTabs from '@/components/TopTabs.vue'
import { routeWorkspaceId } from '@/api/workspaces'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { startScheduleRunner } from '@/views/schedules/runner'

const route = useRoute()
const session = useSessionStore()
const store = useWorkspaceStore()

const stopScheduleRunner = startScheduleRunner()
onUnmounted(stopScheduleRunner)

const WORKSPACE_ROUTES = new Set(['chat', 'schedules', 'schedule-detail'])
const inWorkspace = computed(() => WORKSPACE_ROUTES.has(String(route.name)))

/**
 * 一级分区 key：设置子页共享同一个 SettingsView，不能被重挂载。
 * 分组页面额外带上 workspaceId，切分组（或进未分组）时重挂载；
 * 页面自己消费 draft/conversation/run 参数时 key 不变，不会被打断。
 */
const viewKey = computed(() => {
  if (!inWorkspace.value) {
    return route.name === 'settings-models' ? 'settings' : String(route.name)
  }
  return `${String(route.name)}:${routeWorkspaceId(route.query.workspaceId) ?? ''}`
})

/**
 * 登录身份变化时触发一次旧目录迁移。幂等与并发合并在 store.importLegacy 里，
 * 失败时 store.error 会保留，主页可以直接重试。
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
  <div class="relative flex h-full min-h-0 flex-col overflow-hidden">
    <TopTabs />
    <div class="relative min-h-0 min-w-0 flex-1">
      <router-view :key="viewKey" />
    </div>
    <LoginDialog />
  </div>
</template>
