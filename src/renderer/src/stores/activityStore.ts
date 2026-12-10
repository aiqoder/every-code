import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { ScheduledTask } from '@shared/schedule'

/**
 * 侧栏活动数据：任务（待办）列表的共享副本。
 *
 * 任务原本只活在任务页签里，胶囊撤掉后侧栏要在每个目录下面显示待办数量，
 * 而侧栏和任务页是两个组件。拉取仍由 schedules/runner 统一负责（它本来就在
 * 定时刷新任务、执行到点运行），这里只是接住它发布的最新列表，避免两处各拉一份。
 */
export const useActivityStore = defineStore('activity', () => {
  const tasks = ref<ScheduledTask[]>([])

  function setTasks(next: ScheduledTask[]): void {
    tasks.value = next
  }

  return { tasks, setTasks }
})
