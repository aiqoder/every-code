import { ref } from 'vue'

/**
 * 全局网络错误状态。
 * HTTP 请求无法到达服务器时触发，UI 层订阅后在中央弹窗提示。
 */
const visible = ref(false)
const message = ref('')

/** 触发网络错误弹窗（已显示时保持，不重复叠加） */
export function triggerNetworkError(detail?: string): void {
  message.value = detail || '无法连接服务器，请检查网络或接口地址'
  visible.value = true
}

/** 关闭弹窗（重新连接成功或重新登录后调用） */
export function clearNetworkError(): void {
  visible.value = false
}

export function useNetworkError(): { visible: typeof visible; message: typeof message } {
  return { visible, message }
}
