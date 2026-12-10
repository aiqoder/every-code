<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AgentIcon from '@/components/icons/AgentIcon.vue'
import RefreshIcon from '@/components/icons/RefreshIcon.vue'
import SidebarColumn from '@/components/SidebarColumn.vue'

/**
 * 能力中心外壳：智能体 / 工具 / 技能 / 连接器 四个同级入口。
 * 每页自己负责同步按钮与本地目录操作；外壳只提供导航和重挂刷新。
 */

const route = useRoute()
const router = useRouter()

const current = computed(() => String(route.name || ''))

const items = computed(() => [
  { name: 'agents', label: '智能体', path: '/agents' },
  { name: 'agents-tools', label: '工具', path: '/agents/tools' },
  { name: 'agents-skills', label: '技能', path: '/agents/skills' },
  { name: 'agents-connectors', label: '连接器', path: '/agents/connectors' }
])

function go(name: string, path: string): void {
  if (route.name === name) return
  void router.push(path)
}

/** 换 key 重挂当前页面，页面自己会重拉服务端与本地数据。 */
const reloadVersion = ref(0)
const reloading = ref(false)

function reload(): void {
  reloading.value = true
  reloadVersion.value += 1
  window.setTimeout(() => {
    reloading.value = false
  }, 600)
}
</script>

<template>
  <div class="flex h-full min-h-0 text-[var(--ec-fg)]">
    <SidebarColumn active="agents">
      <aside class="flex w-[232px] shrink-0 flex-col">
        <header class="window-drag flex h-12 shrink-0 items-center gap-2 px-4">
          <AgentIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
          <h1 class="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">能力中心</h1>
          <button
            type="button"
            title="刷新当前页面"
            aria-label="刷新当前页面"
            class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)] disabled:opacity-50"
            :disabled="reloading"
            @click="reload"
          >
            <RefreshIcon class="h-4 w-4" :class="{ 'animate-spin': reloading }" />
          </button>
        </header>

        <nav class="min-h-0 flex-1 overflow-auto px-2 pb-3" aria-label="能力中心">
          <button
            v-for="item in items"
            :key="item.name"
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm"
            :class="
              current === item.name
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
                : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
            "
            :aria-current="current === item.name ? 'page' : undefined"
            @click="go(item.name, item.path)"
          >
            <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
          </button>
        </nav>
      </aside>
    </SidebarColumn>

    <section class="ec-stage flex min-w-0 flex-1 flex-col">
      <router-view :key="reloadVersion" />
    </section>
  </div>
</template>
