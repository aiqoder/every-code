/** 聊天运行中心替身：记录起跑参数与时间轴，供渲染层纯逻辑单元断言。 */
export const runs = []
export const timelines = new Map()

/**
 * 任务里带 @slow 的当成长时间任务：挂到 abort 上，用来测并发守卫与停止。
 * 其余立刻跑完，模拟一次正常子运行。
 */
export function useChatRunStore() {
  return {
    start: async (input) => {
      runs.push({ ...input, startedAt: Date.now() })
      if (input.prompt.includes('@slow')) {
        await new Promise((resolve) => {
          if (input.controller.signal.aborted) return resolve()
          input.controller.signal.addEventListener('abort', () => resolve(), { once: true })
        })
        return {
          conversationId: input.conversationId,
          ok: false,
          stopped: true,
          error: '',
          title: '',
          summary: ''
        }
      }
      // @blocked-task / @blocked-ask：模拟一轮运行里出现了被禁的工具行，
      // 用来验证上层守卫会中止这一轮。
      const blocked = input.prompt.includes('@blocked-task')
        ? { type: 'tool_call_start', toolName: 'Task', toolCallId: 't-blocked', arguments: '{}' }
        : input.prompt.includes('@blocked-ask')
          ? { type: 'ask_question', toolCallId: 'q-blocked' }
          : null
      if (blocked) {
        input.onEvent?.(blocked)
        await new Promise((resolve) => setTimeout(resolve, 0))
        return {
          conversationId: input.conversationId,
          ok: false,
          stopped: true,
          error: '',
          title: '',
          summary: ''
        }
      }
      return {
        conversationId: input.conversationId,
        ok: true,
        stopped: false,
        error: '',
        title: '',
        summary: `子智能体对「${input.prompt.slice(0, 12)}」的结果`
      }
    },
    itemsOf: (id) => timelines.get(id) ?? []
  }
}
