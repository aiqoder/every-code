import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref } from 'vue'

/**
 * 会话运行状态。
 *
 * 聊天的流式请求跟着 ChatView 走，但用户切项目、切会话时页面会重挂载：
 * 运行状态必须独立存在，才能做到
 * - 切走后该会话仍在后台跑，列表里显示绿色 loading；
 * - 跑完回来看到绿色圆点，点一下消掉；
 * - 从终端/待办胶囊一键跳回刚才跑完的那个会话（按目录记最近一条）。
 */
export type RunStatus = 'running' | 'done' | 'failed'

export interface RunRecord {
  conversationId: number
  status: RunStatus
  /** 开始时间，列表按它排序用得到 */
  startedAt: number
  finishedAt: number | null
  error: string
  /** 运行时所在目录，跑完用它记「这个目录最近跑完的会话」 */
  workspace: string
}

const LAST_BY_DIR_KEY = 'everycode.lastConversationByDir'

function directoryKey(dir: string): string {
  return dir.trim().replace(/[\\/]+$/, '')
}

function readLastByDir(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LAST_BY_DIR_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

export const useRunStore = defineStore('runs', () => {
  const runs = ref<Record<number, RunRecord>>({})
  const lastByDir = ref<Record<string, number>>(readLastByDir())

  /** 中止控制器不放进响应式状态，只在这里留个引用，供「停止」和重新进入会话时使用。 */
  const controllers = new Map<number, AbortController>()

  function statusOf(id: number | null | undefined): RunStatus | null {
    if (!id) return null
    return runs.value[id]?.status ?? null
  }

  function recordOf(id: number | null | undefined): RunRecord | null {
    if (!id) return null
    return runs.value[id] ?? null
  }

  function controllerOf(id: number): AbortController | null {
    return controllers.get(id) ?? null
  }

  function begin(id: number, workspace: string, controller?: AbortController): void {
    if (controller) controllers.set(id, controller)
    runs.value = {
      ...runs.value,
      [id]: {
        conversationId: id,
        status: 'running',
        startedAt: Date.now(),
        finishedAt: null,
        error: '',
        workspace
      }
    }
  }

  function finish(id: number, status: Exclude<RunStatus, 'running'>, error = ''): void {
    const current = runs.value[id]
    if (!current) {
      controllers.delete(id)
      return
    }
    controllers.delete(id)
    runs.value = {
      ...runs.value,
      [id]: { ...current, status, error, finishedAt: Date.now() }
    }
    const key = directoryKey(current.workspace)
    if (key && status === 'done') {
      lastByDir.value = { ...lastByDir.value, [key]: id }
      try {
        localStorage.setItem(LAST_BY_DIR_KEY, JSON.stringify(lastByDir.value))
      } catch {
        // 存不下就只保留本次会话内的记忆
      }
    }
  }

  /** 点掉绿点：只清这条提示，不删会话。 */
  function acknowledge(id: number): void {
    if (!runs.value[id]) return
    const next = { ...runs.value }
    delete next[id]
    runs.value = next
  }

  /** 某个目录最近跑完的会话，终端/待办胶囊靠它跳回对话。 */
  function lastInDir(dir: string): number | null {
    const key = directoryKey(dir)
    if (!key) return null
    const id = lastByDir.value[key]
    return typeof id === 'number' && Number.isFinite(id) ? id : null
  }

  return {
    runs,
    statusOf,
    recordOf,
    controllerOf,
    begin,
    finish,
    acknowledge,
    lastInDir
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useRunStore, import.meta.hot))
}
