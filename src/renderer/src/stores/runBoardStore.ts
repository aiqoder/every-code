import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { fetchRunBoard, type RunBoardItem } from '@/api/runs'

/**
 * 运行看板：胶囊的状态源。
 *
 * 过去胶囊靠「本机那条 run 的 Promise」结算，切走会话、重启应用、别的端发起的运行都会
 * 和真实状态对不上：要么早早绿点、要么永远正在执行。服务端的 runhub 才是权威——
 * 一轮从 Begin 到 Finish 都在它这里，结束后还会保留两分钟。
 *
 * 这里只做一件事：定时把 `/api/runs/board` 拉下来。3 秒的延迟对胶囊够用，
 * 也避免为每条会话各保活一条订阅。
 */
const POLL_MS = 3000

export const useRunBoardStore = defineStore('runBoard', () => {
  const runs = ref<RunBoardItem[]>([])
  const serverTime = ref(0)
  /** 最近一次拉取是否成功，失败时保留上一份快照，不闪空白。 */
  const online = ref(false)

  /** 已点掉的提示，key 是 `会话:runId`，同一会话下一轮不会被动隐藏。 */
  const acked = ref<Record<string, true>>({})

  let timer: ReturnType<typeof setInterval> | null = null

  function keyOf(item: Pick<RunBoardItem, 'conversationId' | 'runId'>): string {
    return `${item.conversationId}:${item.runId}`
  }

  function acknowledged(item: RunBoardItem): boolean {
    return Boolean(acked.value[keyOf(item)])
  }

  function acknowledge(item: RunBoardItem): void {
    acked.value = { ...acked.value, [keyOf(item)]: true }
  }

  async function refresh(): Promise<void> {
    try {
      const data = await fetchRunBoard()
      runs.value = Array.isArray(data?.runs) ? data.runs : []
      serverTime.value = Number(data?.serverTime) || Date.now()
      online.value = true
    } catch {
      online.value = false
    }
  }

  function start(): void {
    if (timer) return
    void refresh()
    timer = setInterval(() => void refresh(), POLL_MS)
  }

  function stop(): void {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }

  /** 会话 → 最近一轮，给需要按会话取状态的界面用。 */
  const byConversation = computed(() => {
    const map = new Map<number, RunBoardItem>()
    for (const item of runs.value) map.set(item.conversationId, item)
    return map
  })

  return {
    runs,
    serverTime,
    online,
    byConversation,
    acknowledged,
    acknowledge,
    refresh,
    start,
    stop
  }
})

if (import.meta.hot) acceptHMRUpdate(useRunBoardStore, import.meta.hot)
