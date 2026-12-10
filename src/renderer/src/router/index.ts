import {
  createRouter,
  createWebHashHistory,
  type LocationQuery,
  type RouteLocationRaw
} from 'vue-router'
import { routeWorkspaceId } from '@/api/workspaces'
import { readRailScope } from '@/lib/railScope'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'

/**
 * 依附于一个工作空间、路由 query 里必须带 workspaceId 的页面。
 * 任务已并入对话页的任务页签，只剩 chat；旧的 tasks 路由会在匹配阶段先重定向到 chat。
 */
const WORKSPACE_ROUTES = new Set(['chat'])

/**
 * 打开应用直接进对话页：没有主窗口了，
 * 上次停在哪个分组就回到哪个分组（记录不存在时进未分组作用域）。
 */
function entryRoute(): { name: 'chat'; query?: { workspaceId: string } } {
  const saved = readRailScope()
  return saved ? { name: 'chat', query: { workspaceId: String(saved) } } : { name: 'chat' }
}

function withWorkspaceId(query: LocationQuery, id: number): LocationQuery {
  return { ...query, workspaceId: String(id) }
}

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/detail-popout',
      name: 'detail-popout',
      component: () => import('@/views/detail/DetailPopoutView.vue')
    },
    {
      path: '/',
      component: () => import('@/layouts/AppLayout.vue'),
      children: [
        {
          path: '',
          redirect: entryRoute
        },
        {
          path: 'chat',
          name: 'chat',
          component: () => import('@/views/chat/ChatView.vue')
        },
        // 任务不再是独立整页：统一落到对话页，由主区域「任务」页签铺开展示。
        // 旧链接（含定时任务通知）通过 query 透传，ChatView 读到后自动切到任务页签。
        {
          path: 'schedules',
          name: 'schedules',
          redirect: (to) => ({ name: 'chat', query: { ...to.query, tab: 'schedules' } })
        },
        {
          path: 'schedules/:id',
          name: 'schedule-detail',
          redirect: (to) => ({
            name: 'chat',
            query: { ...to.query, tab: 'schedules', task: String(to.params.id) }
          })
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
        }
      ]
    },
    // 旧链接兜底：主窗口与设置页都已撤掉，统一回到对话页。
    {
      path: '/:pathMatch(.*)*',
      redirect: entryRoute
    }
  ]
})

/**
 * 空间页面统一补齐 workspaceId：
 * - 从空间内其他页面跳转（如任务页跳到对话页）时，沿用来源路由的空间；
 * - 旧链接里的 conversation/run 深链接交给 ChatView 解析归属空间；
 * - 无 workspaceId 的普通旧链接按「未分组」作用域进入；
 * - workspaceId 失效时退回同一页面的「未分组」作用域，不悄悄进入别的空间。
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
    // 旧深链接：会话 / 定时任务运行 / 任务页签归 ChatView 解析，解析不到时按未分组作用域继续。
    const hasDeepLinkIntent =
      typeof to.query.conversation === 'string' ||
      typeof to.query.run === 'string' ||
      to.query.tab === 'schedules'
    if (to.name === 'chat' && hasDeepLinkIntent) return true
    // 没有 workspaceId 的对话/任务页都是「未分组」作用域：
    // 分组只是目录容器，未分组目录同样有自己的对话和任务（workspaceId = 0）。
    return true
  }

  const store = useWorkspaceStore()
  if (!store.items.length) {
    await store.load().catch(() => undefined)
  }
  const spaces = store.items

  if (spaces.some((item) => item.id === targetId)) return true
  // 空间列表暂时读不到（离线/后端未升级）时保留深链接给页面自己处理。
  if (!spaces.length) return true
  // 分组已不存在：留在当前页面，切到未分组作用域。
  return {
    name: to.name,
    params: to.params,
    query: { ...to.query, workspaceId: undefined, ungrouped: '1' },
    hash: to.hash,
    replace: true
  }
})

export default router
