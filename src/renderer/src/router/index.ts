import {
  createRouter,
  createWebHashHistory,
  type LocationQuery,
  type RouteLocationRaw
} from 'vue-router'
import { routeWorkspaceId } from '@/api/workspaces'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'

/** 这些页面依附于一个工作空间，路由 query 里必须带 workspaceId。 */
const WORKSPACE_ROUTES = new Set(['chat', 'schedules', 'schedule-detail'])

function withWorkspaceId(query: LocationQuery, id: number): LocationQuery {
  return { ...query, workspaceId: String(id) }
}

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      component: () => import('@/layouts/AppLayout.vue'),
      children: [
        {
          path: '',
          name: 'home',
          component: () => import('@/views/home/HomeView.vue')
        },
        {
          path: 'chat',
          name: 'chat',
          component: () => import('@/views/chat/ChatView.vue')
        },
        {
          path: 'schedules',
          name: 'schedules',
          component: () => import('@/views/schedules/ScheduleView.vue')
        },
        {
          path: 'schedules/:id',
          name: 'schedule-detail',
          component: () => import('@/views/schedules/ScheduleDetailView.vue')
        },
        {
          path: 'agents',
          component: () => import('@/views/agents/CapabilityLayout.vue'),
          children: [
            {
              path: '',
              name: 'agents',
              component: () => import('@/views/agents/AgentListView.vue')
            },
            // 旧链接（商店 / 我的能力）回到智能体列表或对应分区。
            {
              path: 'store',
              redirect: '/agents'
            },
            {
              path: 'library',
              redirect: '/agents/tools'
            },
            {
              path: 'tools',
              name: 'agents-tools',
              component: () => import('@/views/agents/ToolsView.vue')
            },
            {
              path: 'skills',
              name: 'agents-skills',
              component: () => import('@/views/agents/SkillsView.vue')
            },
            {
              path: 'connectors',
              name: 'agents-connectors',
              component: () => import('@/views/agents/ConnectorsView.vue')
            }
          ]
        },
        {
          path: 'agents/:id/config',
          name: 'agent-config',
          component: () => import('@/views/agents/AgentConfigView.vue')
        },
        {
          path: 'settings',
          component: () => import('@/views/settings/SettingsView.vue'),
          children: [
            {
              path: '',
              name: 'settings',
              component: () => import('@/views/settings/GeneralPanel.vue')
            },
            {
              path: 'models',
              name: 'settings-models',
              component: () => import('@/views/settings/ModelsPanel.vue')
            }
          ]
        }
      ]
    }
  ]
})

/**
 * 空间页面统一补齐 workspaceId：
 * - 从空间内其他页面跳转（如任务页跳到对话页）时，沿用来源路由的空间；
 * - 旧链接里的 conversation/run 深链接交给 ChatView 解析归属空间；
 * - 无 workspaceId 的普通旧链接回主窗口；
 * - workspaceId 失效时也回主窗口，避免悄悄进入别的空间。
 */
router.beforeEach(async (to) => {
  if (!WORKSPACE_ROUTES.has(String(to.name))) return true

  const session = useSessionStore()
  if (!session.loggedIn) return true

  const fromRoute = router.currentRoute.value
  const fromId = routeWorkspaceId(fromRoute.query.workspaceId)
  const targetId = routeWorkspaceId(to.query.workspaceId)

  const redirect = (id: number): RouteLocationRaw => ({
    name: to.name,
    params: to.params,
    query: withWorkspaceId(to.query, id),
    hash: to.hash,
    replace: true
  })

  // 显式进入「未分组」作用域（query.ungrouped=1）：不继承来源分组。
  const explicitUngrouped = to.query.ungrouped === '1'

  // 内部跳转没带 workspaceId（如任务页跳对话页）时直接沿用来源空间，不发请求。
  if (!targetId && fromId && !explicitUngrouped) return redirect(fromId)

  if (!targetId) {
    // 旧深链接：会话/定时任务运行归 ChatView 解析，解析不到时它会把普通 /chat 转回主窗口。
    const hasConversationIntent =
      typeof to.query.conversation === 'string' || typeof to.query.run === 'string'
    if (to.name === 'chat' && hasConversationIntent) return true
    // 无 workspaceId 的 /chat 表示「未分组」作用域：分组只是目录容器，允许没有分组。
    if (to.name === 'chat') return true
    // 任务必须归属某个分组，没有 workspaceId 的 tasks / schedule-detail 回主窗口。
    return { name: 'home' }
  }

  const store = useWorkspaceStore()
  if (!store.items.length) {
    await store.load().catch(() => undefined)
  }
  const spaces = store.items

  if (spaces.some((item) => item.id === targetId)) return true
  // 空间列表暂时读不到（离线/后端未升级）时保留深链接给页面自己处理。
  if (!spaces.length) return true
  return { name: 'home' }
})

export default router
