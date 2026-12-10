import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { TerminalSessionInfo } from '@shared/terminal'

/**
 * 终端会话的渲染层视图：只有一份，全局共享。
 *
 * 主进程才是会话的所有者，这里只是把 `terminal:list` 的结果缓存下来，
 * 给角标、后台面板用。主进程在会话增删时发 `terminal:changed`，
 * 收到就重拉一次，所以角标不会和真实进程状态脱节。
 */
export const useTerminalStore = defineStore('terminal', () => {
  const sessions = ref<TerminalSessionInfo[]>([])
  const ready = ref(false)

  /** 还活着的会话：已退出的 AI 镜像页签仍可查看，但不计入「后台运行中」的角标/数量。 */
  const activeSessions = computed(() => sessions.value.filter((session) => !session.exited))

  const count = computed(() => activeSessions.value.length)

  /** 每个目录的会话数，供对话页的终端按钮角标使用。 */
  const countByCwd = computed(() => {
    const map = new Map<string, number>()
    for (const session of activeSessions.value) {
      map.set(session.cwd, (map.get(session.cwd) || 0) + 1)
    }
    return map
  })

  async function refresh(): Promise<void> {
    const api = window.api?.terminal
    if (!api) {
      sessions.value = []
      return
    }
    sessions.value = await api.list().catch(() => [])
  }

  function init(): void {
    if (ready.value) return
    ready.value = true
    void refresh()
    window.api?.terminal?.onChanged(() => void refresh())
    window.addEventListener('focus', refresh)
  }

  function countIn(cwd?: string): number {
    if (!cwd) return activeSessions.value.length
    return countByCwd.value.get(cwd) || 0
  }

  /** 结束后立刻拉一次，不等主进程的通知，避免按钮上有残留。 */
  async function kill(id: string): Promise<void> {
    await window.api?.terminal.kill(id).catch(() => undefined)
    await refresh()
  }

  async function killAll(): Promise<void> {
    const api = window.api?.terminal
    if (!api) return
    await Promise.all(
      activeSessions.value.map((session) => api.kill(session.id).catch(() => undefined))
    )
    await refresh()
  }

  return { sessions, activeSessions, count, countByCwd, init, refresh, countIn, kill, killAll }
})
