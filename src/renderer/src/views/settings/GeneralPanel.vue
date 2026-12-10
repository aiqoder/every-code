<script setup lang="ts">
import ThemeSwitch from '@/components/ThemeSwitch.vue'
</script>

<template>
  <div class="h-full min-h-0 overflow-auto px-8 py-6">
    <div
      class="flex max-w-xl items-center justify-between gap-4 rounded-md border border-[var(--ec-border)] ec-skin-raised px-4 py-3"
    >
      <span class="text-sm">外观</span>
      <ThemeSwitch />
    </div>
  </div>
</template>
