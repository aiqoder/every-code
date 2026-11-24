<script setup lang="ts">
import FeedbackHost from '@/components/ui/FeedbackHost.vue'
import TooltipLayer from '@/components/ui/TooltipLayer.vue'
import UpdateNotifier from '@/components/UpdateNotifier.vue'
import NetworkErrorDialog from '@/components/NetworkErrorDialog.vue'
import BackgroundDock from '@/components/BackgroundDock.vue'
import ProcessManagerOverlay from '@/components/processes/ProcessManagerOverlay.vue'
import { useThemeStore } from '@/stores/themeStore'

useThemeStore()
</script>

<template>
  <div class="h-full min-h-0">
    <router-view />
    <UpdateNotifier />
    <NetworkErrorDialog />
    <ProcessManagerOverlay />
    <BackgroundDock />
    <FeedbackHost />
    <TooltipLayer />
  </div>
</template>
