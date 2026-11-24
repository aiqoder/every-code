<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import ProcessManagerPanel from './ProcessManagerPanel.vue'
import { useProcessManagerStore } from '@/stores/processManagerStore'

/**
 * 「进程管理器」的全局浮窗。
 *
 * 挂在 App 根上，任何页面都能开：不绑工作目录、不寄生在开发浮窗里，因为
 * AI 起的进程可能跑在任意目录，从对话页 / `/ps` 直接就能看。
 * 面板只在 open 变 true（组件重建）时查一次进程表，不做轮询。
 */
const store = useProcessManagerStore()

function onKeydown(event: KeyboardEvent): void {
  if (!store.open) return
  if (event.key !== 'Escape') return
  event.preventDefault()
  store.close()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <!-- 遮罩：点空白处关闭 -->
    <div
      v-if="store.open"
      class="window-no-drag fixed inset-0 z-[95] flex items-center justify-center bg-[var(--ec-overlay)] px-4"
      @click.self="store.close()"
    >
      <div
        class="flex h-[min(620px,80vh)] w-[min(820px,92vw)] flex-col overflow-hidden rounded-2xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] text-[var(--ec-fg)] shadow-2xl"
      >
        <ProcessManagerPanel closable @close="store.close()" />
      </div>
    </div>
  </Teleport>
</template>
