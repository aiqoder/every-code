<script setup lang="ts">
import { ref } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import { getHealth } from '@/api/health'
import { useSessionStore } from '@/stores/sessionStore'
import {
  clearNetworkError,
  triggerNetworkError,
  useNetworkError
} from '@/lib/networkGuard'

const { visible, message } = useNetworkError()
const session = useSessionStore()
const reconnecting = ref(false)

/** 重新连接：健康检查成功后关闭弹窗；失败保持弹窗可重试 */
async function onReconnect(): Promise<void> {
  if (reconnecting.value) return
  reconnecting.value = true
  try {
    await getHealth()
    clearNetworkError()
  } catch (err) {
    triggerNetworkError(err instanceof Error ? err.message : undefined)
  } finally {
    reconnecting.value = false
  }
}

/** 重新登录：清除本地密钥，登录界面自动出现 */
function onRelogin(): void {
  session.logout()
  clearNetworkError()
}
</script>

<template>
  <UiDialog
    :show="visible"
    title="网络错误"
    width="360px"
    :mask-closable="false"
    :close-on-esc="false"
    :closable="false"
  >
    <p class="m-0 text-sm leading-6 text-[var(--ec-fg-muted)]">{{ message }}</p>
    <template #footer>
      <UiButton :disabled="reconnecting" @click="onRelogin">重新登录</UiButton>
      <UiButton type="primary" :loading="reconnecting" :disabled="reconnecting" @click="onReconnect">
        {{ reconnecting ? '连接中…' : '重新连接' }}
      </UiButton>
    </template>
  </UiDialog>
</template>
