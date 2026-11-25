import { listServerAgents, listModels, type AgentItem, type ModelItem } from '@/api/catalog'
import { useSessionStore } from '@/stores/sessionStore'

interface TaskCatalog {
  agents: AgentItem[]
  models: ModelItem[]
  error: string
}

/**
 * 定时任务在服务端到点执行，那时用户的电脑不一定在线，所以任务页用的是服务端智能体，
 * 不是本机安装的那一份。
 */
export async function loadTaskCatalog(): Promise<TaskCatalog> {
  const session = useSessionStore()
  if (!session.loggedIn) return { agents: [], models: [], error: '' }
  const [agents, models] = await Promise.all([
    listServerAgents().catch(() => []),
    listModels().catch(() => [])
  ])
  return { agents, models, error: '' }
}
