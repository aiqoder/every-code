import { ref } from 'vue'
import { defineStore } from 'pinia'

/**
 * 「进程管理器」面板的全局开关。
 *
 * 面板本身是全局的（挂在 App 根上），不依赖工作目录、也不属于开发浮窗：
 * 进程可能在任意目录里跑，任何页面（对话、/ps 快捷指令、将来别的入口）
 * 都能用它打开观察窗。
 */
export const useProcessManagerStore = defineStore('processManager', () => {
  const open = ref(false)

  function openPanel(): void {
    open.value = true
  }

  function close(): void {
    open.value = false
  }

  function toggle(): void {
    open.value = !open.value
  }

  return { open, openPanel, close, toggle }
})
