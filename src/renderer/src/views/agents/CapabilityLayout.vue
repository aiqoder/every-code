<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from '@/components/ui/feedback'
import AgentIcon from '@/views/chat/components/icons/AgentIcon.vue'
import PlusIcon from '@/views/chat/components/icons/PlusIcon.vue'
import FolderIcon from '@/views/chat/components/icons/FolderIcon.vue'
import RefreshIcon from '@/views/chat/components/icons/RefreshIcon.vue'
import InstallPackagePanel from './components/InstallPackagePanel.vue'

/**
 * 能力中心外壳：左侧只留两项——智能体 / 我的能力；智能体商店改为列表页上的弹窗。
 * 原来的「技能库」「MCP 服务」两个全局分区已经下线，能力改为按智能体绑定。
 */

const route = useRoute()
const router = useRouter()

const current = computed(() => String(route.name || ''))

const items = computed(() => [
  { name: 'agents', label: '智能体', path: '/agents' },
  { name: 'agents-library', label: '我的能力', path: '/agents/library' }
])

function go(name: string, path: string): void {
  if (route.name === name) return
  void router.push(path)
}

const message = useMessage()
/** 重新同步：换 key 重挂当前页面，页面自己会重拉数据。 */
const reloadVersion = ref(0)
const reloading = ref(false)

const installOpen = ref(false)
const installing = ref(false)
const installError = ref('')

function openInstall(): void {
  installError.value = ''
  installOpen.value = true
}

async function onInstallFiles(files: File[]): Promise<void> {
  const accepted = files.filter((file) => /\.(cpk|agent)$/i.test(file.name))
  if (!accepted.length) {
    installError.value = '请选择 .cpk 或 .agent 文件'
    return
  }
  if (!window.api?.files?.pathForFile || !window.api.loop?.installPackage) {
    installError.value = '只能在桌面端安装'
    return
  }
  installing.value = true
  installError.value = ''
  try {
    for (const file of accepted) {
      const filePath = window.api.files.pathForFile(file)
      if (!filePath) throw new Error('没有读到文件路径')
      await window.api.loop.installPackage(filePath, [])
    }
    installOpen.value = false
    reload()
    message.success('已安装插件')
  } catch (err) {
    installError.value = err instanceof Error ? err.message : '安装失败'
  } finally {
    installing.value = false
  }
}

async function openPackagesDir(): Promise<void> {
  try {
    await window.api?.loop?.openPackagesDir?.()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打开插件目录失败')
  }
}

function reload(): void {
  reloading.value = true
  reloadVersion.value += 1
  message.success('已重新同步')
  window.setTimeout(() => {
    reloading.value = false
  }, 600)
}
</script>

<template>
  <div class="flex h-full min-h-0 text-[var(--ec-fg)]">
    <aside class="ec-list flex w-[232px] shrink-0 flex-col border-r border-[var(--ec-border)]">
      <header class="window-drag flex h-12 shrink-0 items-center gap-2 px-4">
        <AgentIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
        <h1 class="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">能力中心</h1>
        <button
          type="button"
          title="安装插件"
          aria-label="安装插件"
          class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-accent)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="openInstall"
        >
          <PlusIcon class="h-4 w-4" />
        </button>
        <button
          type="button"
          title="打开本机插件目录"
          aria-label="打开本机插件目录"
          class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
          @click="openPackagesDir"
        >
          <FolderIcon class="h-4 w-4" />
        </button>
        <button
          type="button"
          title="重新同步智能体与技能库"
          aria-label="重新同步"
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

    <section class="ec-stage flex min-w-0 flex-1 flex-col">
      <router-view :key="reloadVersion" />
    </section>

    <InstallPackagePanel
      :show="installOpen"
      :busy="installing"
      :error="installError"
      @close="installOpen = false"
      @files="onInstallFiles"
    />
  </div>
</template>
