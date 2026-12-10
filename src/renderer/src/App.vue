<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import FeedbackHost from '@/components/ui/FeedbackHost.vue'
import TooltipLayer from '@/components/ui/TooltipLayer.vue'
import UpdateNotifier from '@/components/UpdateNotifier.vue'
import NetworkErrorDialog from '@/components/NetworkErrorDialog.vue'
import ProcessManagerOverlay from '@/components/processes/ProcessManagerOverlay.vue'
import { useThemeStore } from '@/stores/themeStore'

useThemeStore()

const route = useRoute()
/** 独立详情窗口只画面板，不带主窗口的浮层（进程面板、后台小坞、更新提示等）。 */
const detailPopout = computed(() => route.name === 'detail-popout')
</script>

<template>
  <div class="h-full min-h-0">
    <router-view />
    <template v-if="!detailPopout">
      <UpdateNotifier />
      <NetworkErrorDialog />
      <ProcessManagerOverlay />
      <FeedbackHost />
      <TooltipLayer />
    </template>
  </div>
</template>
