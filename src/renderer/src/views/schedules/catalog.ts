import { listRunnableAgents, listModels, type AgentItem, type ModelItem } from '@/api/catalog'
import { useSessionStore } from '@/stores/sessionStore'

interface TaskCatalog {
  agents: AgentItem[]
  models: ModelItem[]
  error: string
}

/**
 * 定时任务在服务端到点执行，但技能仍在本机跑，所以只能选本机可用的智能体：
 * 本机 clientId 名下的，或技能目录在本机存在的共享条目（listRunnableAgents）。
 */
export async function loadTaskCatalog(): Promise<TaskCatalog> {
  const session = useSessionStore()
  if (!session.loggedIn) return { agents: [], models: [], error: '' }
  const [agents, models] = await Promise.all([
    listRunnableAgents().catch(() => []),
    listModels().catch(() => [])
  ])
  return { agents, models, error: '' }
}
