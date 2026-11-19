import { listAgents, listModels, type AgentItem, type ModelItem } from '@/api/catalog'
import { useSessionStore } from '@/stores/sessionStore'
import { syncInstalledPackages } from '@/views/agents/syncInstalled'

interface TaskCatalog {
  agents: AgentItem[]
  models: ModelItem[]
  error: string
}

let syncedKey = ''
let syncError = ''
let pending: Promise<void> | null = null

/**
 * 任务页首次直达时，本机内置智能体可能还没同步到服务器，先同步一次再拉列表，
 * 否则新用户打开任务页会没有可选的智能体。同一登录身份只同步一次。
 */
export async function loadTaskCatalog(): Promise<TaskCatalog> {
  const session = useSessionStore()
  if (!session.loggedIn) return { agents: [], models: [], error: '' }
  const key = `${session.apiBase}|${session.apiKey}`
  if (key !== syncedKey) {
    if (!pending) {
      const target = key
      pending = syncInstalledPackages()
        .then((result) => {
          if (target !== `${session.apiBase}|${session.apiKey}`) return
          syncError = result.error
          if (!result.error) syncedKey = target
        })
        .catch((err: unknown) => {
          syncError = err instanceof Error ? err.message : '同步智能体失败'
        })
        .finally(() => {
          pending = null
        })
    }
    await pending
  }
  const [agents, models] = await Promise.all([
    listAgents().catch(() => []),
    listModels().catch(() => [])
  ])
  return { agents, models, error: syncError }
}
