<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import SettingsIcon from '@/views/chat/components/icons/SettingsIcon.vue'

const route = useRoute()
const router = useRouter()

const items = [
  { name: 'settings', label: '通用' },
  { name: 'settings-models', label: '模型' }
] as const

function active(name: string): boolean {
  return route.name === name
}
</script>

<template>
  <div class="flex h-full min-h-0 text-[var(--ec-fg)]">
    <aside class="ec-list flex w-[232px] shrink-0 flex-col border-r border-[var(--ec-border)]">
      <header class="window-drag flex h-12 shrink-0 items-center gap-2 px-4">
        <SettingsIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
        <h1 class="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">设置</h1>
      </header>
      <nav class="min-h-0 flex-1 overflow-auto px-2 pb-3" aria-label="设置">
        <button
          v-for="item in items"
          :key="item.name"
          type="button"
          class="flex w-full items-center rounded-md px-3 py-2 text-left text-sm"
          :class="
            active(item.name)
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
          "
          :aria-current="active(item.name) ? 'page' : undefined"
          @click="router.push({ name: item.name })"
        >
          {{ item.label }}
        </button>
      </nav>
    </aside>
    <section class="ec-stage flex min-w-0 flex-1 flex-col">
      <router-view class="h-full" />
    </section>
  </div>
</template>
