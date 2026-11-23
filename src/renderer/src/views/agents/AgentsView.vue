<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useMessage } from '@/components/ui/feedback'
import { listAgents, usableAgentId, type AgentItem } from '@/api/catalog'
import { removePackage, listPredefinedTools } from '@/api/packages'
import { useSessionStore } from '@/stores/sessionStore'
import type { LoopPackage } from '@shared/loop'
import { syncPackageAgent } from '@/views/chat/syncPackage'
import AgentIcon from '@/views/chat/components/icons/AgentIcon.vue'
import PlusIcon from '@/views/chat/components/icons/PlusIcon.vue'
import FolderIcon from '@/views/chat/components/icons/FolderIcon.vue'
import RefreshIcon from '@/views/chat/components/icons/RefreshIcon.vue'
import InstallPackagePanel from './components/InstallPackagePanel.vue'
import PackageUiDialog from './components/PackageUiDialog.vue'
import LibraryToolsPanel from './components/library/LibraryToolsPanel.vue'
import LibrarySkillsPanel from './components/library/LibrarySkillsPanel.vue'
import McpPanel from './components/mcp/McpPanel.vue'
import { fetchLibraryCounts } from './libraryCounts'
import { syncInstalledPackages } from './syncInstalled'

const session = useSessionStore()
const message = useMessage()
const agents = ref<AgentItem[]>([])
const packages = ref<LoopPackage[]>([])
const toolsDir = ref('')
const toolNotes = ref<string[]>([])
const agentId = ref(localStorage.getItem('everycode.agentId') || '')
const packageBusy = ref(false)
const actionId = ref('')
const errorText = ref('')
const installOpen = ref(false)
const installError = ref('')
/** 重新同步中；也是防抖的一部分，避免请求叠加。 */
const reloading = ref(false)
/** 最近一次重新同步的时间戳，用于 10 秒内只触发一次。 */
let lastReloadAt = 0
/** 自增后让已挂载的工具库 / 技能库面板各自重拉一次列表。 */
const reloadToken = ref(0)

const palette = ['#3557f5', '#0a7a56', '#c2410c', '#6d5bd0', '#e11d48', '#0e7490']
const query = ref('')
const uiPkg = ref<LoopPackage | null>(null)
/** 二级栏当前分区：智能体（本机与服务器合并）/ 工具库 / 技能库 / MCP 服务。 */
const scope = ref<'agents' | 'tools' | 'skills' | 'mcp'>('agents')
/**
 * 工具库 / 技能库 / MCP 条目数。
 * 面板惰性挂载，进入前侧栏也要有数字：boot 时预查询一次，面板加载后再按自己的列表回报。
 */
const toolsCount = ref(0)
const skillsCount = ref(0)
const mcpCount = ref(0)
/** 预查询与面板回报谁在后谁生效，避免慢请求把新数字覆盖回旧值。 */
let countsSeq = 0

const linkedIds = computed(
  () =>
    new Set(packages.value.map((item) => item.remoteId).filter((id): id is number => id != null))
)

const installedPackages = computed(() =>
  packages.value.filter((item) => hit(item.name, item.description))
)

const shownAgents = computed(() =>
  agents.value.filter((item) => !linkedIds.value.has(item.id) && hit(item.name, item.description))
)

/** 当前分区里要展示的本机包。 */
const visiblePackages = computed(() => installedPackages.value)

/**
 * 合并视图里的智能体总数：本机包 + 服务器上还没落到本机的智能体。
 * 本机包已经代表同名服务器智能体，不重复计数。
 */
const agentCount = computed(() => packages.value.length + shownAgents.value.length)

watch(agentId, (value) => localStorage.setItem('everycode.agentId', value))

watch(
  () => session.loggedIn,
  (loggedIn, wasLoggedIn) => {
    if (loggedIn && !wasLoggedIn) void boot()
  }
)

onMounted(() => {
  void boot()
})

function hit(name: string, description: string): boolean {
  const text = query.value.trim().toLowerCase()
  if (!text) return true
  return name.toLowerCase().includes(text) || description.toLowerCase().includes(text)
}

function initial(name: string): string {
  const text = name.trim()
  return text ? text.slice(0, 1).toUpperCase() : '?'
}

function colorOf(name: string): string {
  let index = 0
  for (const char of name) index = (index + char.charCodeAt(0)) % palette.length
  return palette[index]
}

function slugForPackage(item: LoopPackage): string {
  if (item.remoteId == null) return ''
  return agents.value.find((agent) => agent.id === item.remoteId)?.agentId || ''
}

function packageActive(item: LoopPackage): boolean {
  const slug = slugForPackage(item)
  return slug !== '' && slug === agentId.value
}

async function boot(): Promise<void> {
  errorText.value = ''
  await loadHome()
  agents.value = await listAgents().catch(() => [])
  if (!session.loggedIn) {
    resetLibraryCounts()
    return
  }
  // 与下面的包同步并行：侧栏数字不必等同步结束。
  void refreshLibraryCounts()
  try {
    const synced = await syncInstalledPackages()
    if (synced.error) errorText.value = synced.error
    if (synced.changed) {
      await loadHome()
      agents.value = await listAgents().catch(() => agents.value)
      // 插件包同步会带来新的工具 / 技能条目。
      void refreshLibraryCounts()
    }
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '同步智能体失败'
  }
  agentId.value = usableAgentId(agentId.value, agents.value)
}

/** 三个库的数字在面板打开前也要正确，这里统一预查询。 */
async function refreshLibraryCounts(): Promise<void> {
  if (!session.loggedIn) {
    resetLibraryCounts()
    return
  }
  const seq = ++countsSeq
  const next = await fetchLibraryCounts({
    tools: toolsCount.value,
    skills: skillsCount.value,
    mcp: mcpCount.value
  })
  if (seq !== countsSeq) return
  toolsCount.value = next.tools
  skillsCount.value = next.skills
  mcpCount.value = next.mcp
}

function resetLibraryCounts(): void {
  countsSeq += 1
  toolsCount.value = 0
  skillsCount.value = 0
  mcpCount.value = 0
}

/** 面板按自己加载到的列表回报条目数，口径与预查询一致。 */
function onPanelCount(kind: 'tools' | 'skills' | 'mcp', value: number): void {
  countsSeq += 1
  if (kind === 'tools') toolsCount.value = value
  else if (kind === 'skills') skillsCount.value = value
  else mcpCount.value = value
}

async function loadHome(): Promise<void> {
  if (!window.api?.loop?.listAgentHome) return
  const home = await window.api.loop.listAgentHome()
  toolsDir.value = home.toolsDir || ''
  packages.value = Array.isArray(home.packages) ? home.packages : []
  toolNotes.value = Array.isArray(home.toolNotes) ? home.toolNotes : []
}

function replacePackage(pkg: LoopPackage): void {
  const index = packages.value.findIndex((item) => item.id === pkg.id)
  if (index < 0) {
    packages.value = [pkg, ...packages.value]
    return
  }
  packages.value.splice(index, 1, pkg)
}

async function publishPackage(pkg: LoopPackage, select: boolean): Promise<void> {
  if (!session.loggedIn) return
  const remoteId = await syncPackageAgent(pkg)
  if (remoteId !== pkg.remoteId && window.api?.loop?.setPackageRemoteId) {
    const updated = await window.api.loop.setPackageRemoteId(pkg.id, remoteId)
    if (updated) replacePackage(updated)
  }
  agents.value = await listAgents().catch(() => agents.value)
  if (select) {
    const slug = agents.value.find((item) => item.id === remoteId)?.agentId || ''
    if (slug) agentId.value = slug
  }
}

function openInstall(): void {
  installError.value = ''
  installOpen.value = true
}

function closeInstall(): void {
  if (packageBusy.value) return
  installOpen.value = false
}

/** 在系统文件管理器里打开本机插件安装目录。 */
async function onOpenPackagesDir(): Promise<void> {
  if (!window.api?.loop?.openPackagesDir) {
    errorText.value = '插件目录只能在桌面端打开'
    return
  }
  try {
    await window.api.loop.openPackagesDir()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '打开插件目录失败'
  }
}

/** 一键重新同步智能体并刷新工具库 / 技能库；10 秒内重复点击只生效一次。 */
async function onReload(): Promise<void> {
  if (reloading.value) return
  const now = Date.now()
  if (now - lastReloadAt < 10_000) return
  lastReloadAt = now
  reloading.value = true
  try {
    await boot()
    reloadToken.value += 1
    if (!errorText.value) message.success('已重新同步')
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '重新同步失败'
  } finally {
    reloading.value = false
  }
}

async function onInstallFiles(files: File[]): Promise<void> {
  const accepted = files.filter((file) => /\.(cpk|agent)$/i.test(file.name))
  if (accepted.length === 0) {
    installError.value = '请选择 .cpk 或 .agent 文件'
    return
  }
  if (!window.api?.files?.pathForFile || !window.api.loop?.installPackage) {
    installError.value = '插件只能在桌面端安装'
    return
  }
  packageBusy.value = true
  installError.value = ''
  let installedAny = false
  try {
    // 服务端预定义工具名也算占用：包要用 read/edit 应当选装，而不是自带同名工具。
    // 拉不到清单（未登录/断网）时退回只校验本机内置名，不阻断安装。
    let reserved: string[] = []
    try {
      reserved = (await listPredefinedTools()).map((tool) => tool.name)
    } catch {
      reserved = []
    }
    for (const file of accepted) {
      const filePath = window.api.files.pathForFile(file)
      if (!filePath) throw new Error('没有读到插件路径')
      const installed = await window.api.loop.installPackage(filePath, reserved)
      if (!installed) continue
      replacePackage(installed)
      installedAny = true
      if (session.loggedIn) await publishPackage(installed, true)
    }
    installOpen.value = false
  } catch (err) {
    installError.value = err instanceof Error ? err.message : '安装插件失败'
  } finally {
    packageBusy.value = false
    // 插件包会同步自己的工具 / 技能条目，侧栏数字要跟着变。
    if (installedAny && session.loggedIn) void refreshLibraryCounts()
  }
}

function onSelectServerAgent(item: AgentItem): void {
  if (!item.agentId) {
    errorText.value = '这个智能体还没有可用的标识'
    return
  }
  agentId.value = item.agentId
  errorText.value = ''
}

async function onSelectPackage(id: string): Promise<void> {
  const pkg = packages.value.find((item) => item.id === id)
  if (!pkg) return
  if (pkg.remoteId) {
    const slug = slugForPackage(pkg)
    if (!slug) {
      errorText.value = '这个智能体还没有可用的标识'
      return
    }
    agentId.value = slug
    errorText.value = ''
    return
  }
  if (!session.loggedIn) {
    errorText.value = '请先登录，再把这个智能体同步到服务器'
    return
  }
  packageBusy.value = true
  errorText.value = ''
  try {
    await publishPackage(pkg, true)
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '同步智能体失败'
  } finally {
    packageBusy.value = false
  }
}

async function onReregister(id: string): Promise<void> {
  const pkg = packages.value.find((item) => item.id === id)
  if (!pkg || actionId.value || packageBusy.value) return
  if (!session.loggedIn) {
    errorText.value = '请先登录，再把这个智能体同步到服务器'
    return
  }
  actionId.value = id
  errorText.value = ''
  try {
    await publishPackage(pkg, false)
    message.success(`已更新「${pkg.name}」在服务器上的登记`)
    void refreshLibraryCounts()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '重新注册失败'
  } finally {
    actionId.value = ''
  }
}

async function onUninstallPackage(id: string): Promise<void> {
  if (!window.api?.loop?.uninstallPackage || actionId.value || packageBusy.value) return
  const pkg = packages.value.find((item) => item.id === id)
  if (!pkg) return
  if (
    !window.confirm(
      '卸载这个智能体插件？本机文件会删除，服务器上由它同步的智能体与包内工具也会一并清理（你在控制台手动绑定的工具不受影响）。'
    )
  )
    return
  actionId.value = id
  errorText.value = ''
  try {
    // 先清服务端投影，再删本机文件：服务端失败时本机还留着，用户可以重试。
    try {
      await removePackage(id)
    } catch (err) {
      errorText.value = err instanceof Error ? err.message : '清理服务器上的插件登记失败'
      return
    }
    await window.api.loop.uninstallPackage(id)
    packages.value = packages.value.filter((item) => item.id !== id)
    if (uiPkg.value?.id === id) uiPkg.value = null
    // 服务器上由包同步的工具 / 技能已清理。
    void refreshLibraryCounts()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '卸载失败'
  } finally {
    actionId.value = ''
  }
}

/** 把本机包重新打成 .cpk，输出到用户选的目录（默认下载目录）。 */
async function onExportPackage(id: string): Promise<void> {
  if (!window.api?.loop?.exportPackage || actionId.value || packageBusy.value) return
  const pkg = packages.value.find((item) => item.id === id)
  if (!pkg) return
  actionId.value = id
  errorText.value = ''
  try {
    const dest = await window.api.loop.exportPackage(id)
    if (!dest) return
    const file = dest.split(/[\\/]/).pop() || dest
    const dir = dest.slice(0, dest.length - file.length).replace(/[\\/]$/, '') || dest
    message.success(`已输出 ${file} 到 ${dir}`)
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '打包输出失败'
  } finally {
    actionId.value = ''
  }
}

function openPackageEnv(item: LoopPackage): void {
  uiPkg.value = item
}

function onUiShow(open: boolean): void {
  if (!open) uiPkg.value = null
}

function onPackageEnvSaved(pkg: LoopPackage): void {
  replacePackage(pkg)
}

async function onOpenToolsDir(): Promise<void> {
  if (!window.api?.loop?.openToolsDir) {
    errorText.value = toolsDir.value ? `工具目录：${toolsDir.value}` : '工具目录只能在桌面端打开'
    return
  }
  try {
    await window.api.loop.openToolsDir()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '打开工具目录失败'
  }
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
          class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-accent)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-50"
          :disabled="packageBusy"
          @click="openInstall"
        >
          <PlusIcon class="h-4 w-4" />
        </button>
        <button
          type="button"
          title="打开本机插件目录"
          aria-label="打开本机插件目录"
          class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
          @click="onOpenPackagesDir"
        >
          <FolderIcon class="h-4 w-4" />
        </button>
        <button
          type="button"
          title="重新同步智能体、工具库与技能库"
          aria-label="重新同步"
          class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)] disabled:opacity-50"
          :disabled="reloading"
          @click="onReload"
        >
          <RefreshIcon class="h-4 w-4" :class="{ 'animate-spin': reloading }" />
        </button>
      </header>
      <nav class="min-h-0 flex-1 overflow-auto px-2 pb-3" aria-label="能力中心">
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm"
          :class="
            scope === 'agents'
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
          "
          :aria-current="scope === 'agents' ? 'page' : undefined"
          @click="scope = 'agents'"
        >
          <span class="min-w-0 flex-1 truncate">智能体</span>
          <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{ agentCount }}</span>
        </button>
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm"
          :class="
            scope === 'tools'
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
          "
          :aria-current="scope === 'tools' ? 'page' : undefined"
          @click="scope = 'tools'"
        >
          <span class="min-w-0 flex-1 truncate">工具库</span>
          <span v-if="session.loggedIn" class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{
            toolsCount
          }}</span>
        </button>
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm"
          :class="
            scope === 'skills'
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
          "
          :aria-current="scope === 'skills' ? 'page' : undefined"
          @click="scope = 'skills'"
        >
          <span class="min-w-0 flex-1 truncate">技能库</span>
          <span v-if="session.loggedIn" class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{
            skillsCount
          }}</span>
        </button>
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm"
          :class="
            scope === 'mcp'
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
          "
          :aria-current="scope === 'mcp' ? 'page' : undefined"
          @click="scope = 'mcp'"
        >
          <span class="min-w-0 flex-1 truncate">MCP 服务</span>
          <span v-if="session.loggedIn" class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{
            mcpCount
          }}</span>
        </button>
      </nav>
      <footer class="shrink-0 border-t border-[var(--ec-border)] p-2">
        <button
          type="button"
          class="w-full truncate rounded-md px-2 py-1 text-left text-[11px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
          :title="toolsDir"
          @click="onOpenToolsDir"
        >
          自定义工具目录
        </button>
      </footer>
    </aside>

    <section class="ec-stage flex min-w-0 flex-1 flex-col">
      <template v-if="scope === 'agents'">
        <div
          class="window-drag flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
        >
          <p class="min-w-0 flex-1 truncate text-sm font-medium">全部智能体</p>
          <input
            v-model="query"
            type="search"
            placeholder="搜索智能体"
            aria-label="搜索智能体"
            class="h-7 w-52 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
          />
        </div>
        <p
          v-if="errorText"
          class="mx-5 mt-3 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-sm text-[var(--ec-danger)]"
        >
          {{ errorText }}
        </p>
        <div class="mt-3 min-h-0 flex-1 overflow-auto px-5 pb-4">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <article
              v-for="item in visiblePackages"
              :key="item.id"
              class="flex flex-col rounded-xl border px-3 py-3"
              :class="
                packageActive(item)
                  ? 'border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)]'
                  : 'border-[var(--ec-border)] ec-skin-raised'
              "
            >
              <button
                type="button"
                class="flex w-full items-start gap-2 rounded-lg text-left"
                @click="onSelectPackage(item.id)"
              >
                <img
                  v-if="item.avatar"
                  :src="item.avatar"
                  alt=""
                  class="h-9 w-9 shrink-0 rounded-full object-cover"
                />
                <span
                  v-else
                  class="grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-medium text-white"
                  :style="{ background: colorOf(item.name) }"
                >
                  {{ initial(item.name) }}
                </span>
                <span class="min-w-0 flex-1">
                  <span class="flex items-baseline gap-2">
                    <span class="truncate text-sm">{{ item.name }}</span>
                    <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">{{
                      item.version
                    }}</span>
                  </span>
                  <span class="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]">
                    {{ item.description || '暂无简介' }}
                  </span>
                  <span
                    v-if="!item.remoteId"
                    class="mt-0.5 block text-xs text-[var(--ec-attention)]"
                  >
                    未同步
                  </span>
                </span>
              </button>
              <div class="mt-2 flex items-center justify-end gap-1">
                <button
                  v-if="item.hasUi"
                  type="button"
                  class="rounded-md px-1 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
                  :class="
                    item.configured
                      ? 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
                      : 'text-[var(--ec-attention)]'
                  "
                  @click="openPackageEnv(item)"
                >
                  配置
                </button>
                <button
                  type="button"
                  title="重新注册"
                  aria-label="重新注册"
                  class="grid h-7 w-7 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)] disabled:opacity-40"
                  :disabled="packageBusy || actionId !== ''"
                  @click="onReregister(item.id)"
                >
                  <svg viewBox="0 0 16 16" class="h-3.5 w-3.5" fill="none" aria-hidden="true">
                    <path
                      d="M13.5 8a5.5 5.5 0 0 1-9.4 3.9M2.5 8a5.5 5.5 0 0 1 9.4-3.9"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linecap="round"
                    />
                    <path
                      d="M13.6 3.2v3.1H10.5M2.4 12.8V9.7h3.1"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
                <button
                  type="button"
                  title="打包输出"
                  aria-label="打包输出"
                  class="grid h-7 w-7 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-accent)] disabled:opacity-40"
                  :disabled="packageBusy || actionId !== ''"
                  @click="onExportPackage(item.id)"
                >
                  <svg viewBox="0 0 16 16" class="h-3.5 w-3.5" fill="none" aria-hidden="true">
                    <path
                      d="M8 10.4V3.3M5.2 6.1 8 3.3l2.8 2.8"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                    <path
                      d="M3.1 9.7v2.3a.9.9 0 0 0 .9.9h8a.9.9 0 0 0 .9-.9v-2.3"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
                <button
                  type="button"
                  title="卸载"
                  aria-label="卸载"
                  class="grid h-7 w-7 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-danger)] disabled:opacity-40"
                  :disabled="packageBusy || actionId !== ''"
                  @click="onUninstallPackage(item.id)"
                >
                  <svg viewBox="0 0 16 16" class="h-3.5 w-3.5" fill="none" aria-hidden="true">
                    <path
                      d="M3.5 4.5h9M6.5 4.5V3.2h3V4.5M4.5 4.5l.6 8.2h5.8l.6-8.2"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
              </div>
            </article>

            <article
              v-for="item in shownAgents"
              :key="`agent-${item.id}`"
              class="flex flex-col rounded-xl border px-3 py-3"
              :class="
                item.agentId && item.agentId === agentId
                  ? 'border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)]'
                  : 'border-[var(--ec-border)] ec-skin-raised hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)]'
              "
            >
              <button
                type="button"
                class="flex w-full items-start gap-2 rounded-lg text-left"
                @click="onSelectServerAgent(item)"
              >
                <span
                  class="grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-medium text-white"
                  :style="{ background: colorOf(item.name) }"
                >
                  {{ initial(item.name) }}
                </span>
                <span class="min-w-0 flex-1">
                  <span class="flex items-baseline gap-1.5">
                    <span class="truncate text-sm">{{ item.name }}</span>
                    <span
                      v-if="item.isDefault"
                      class="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--ec-accent)_18%,transparent)] px-1.5 text-[11px] text-[var(--ec-accent)]"
                      >默认</span
                    >
                    <span
                      v-else-if="item.isGlobal"
                      class="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                      >全局</span
                    >
                  </span>
                  <span class="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]">
                    {{ item.description || '暂无简介' }}
                  </span>
                  <span class="mt-0.5 block text-xs text-[var(--ec-fg-muted)]">服务器</span>
                </span>
              </button>
            </article>
          </div>
          <p
            v-if="visiblePackages.length === 0 && shownAgents.length === 0"
            class="py-3 text-xs text-[var(--ec-fg-muted)]"
          >
            {{
              query.trim()
                ? '没有匹配的智能体'
                : session.loggedIn
                  ? '还没有可用的智能体，点「安装」添加插件'
                  : '还没有安装智能体，登录后可同步服务器上的智能体'
            }}
          </p>
          <p
            v-for="note in toolNotes.slice(0, 3)"
            :key="note"
            class="mt-4 text-xs leading-5 text-[var(--ec-attention)]"
          >
            {{ note }}
          </p>
        </div>
      </template>

      <LibraryToolsPanel
        v-else-if="scope === 'tools'"
        class="min-h-0 flex-1"
        :logged-in="session.loggedIn"
        :reload-token="reloadToken"
        @count="onPanelCount('tools', $event)"
      />
      <LibrarySkillsPanel
        v-else-if="scope === 'skills'"
        class="min-h-0 flex-1"
        :logged-in="session.loggedIn"
        :reload-token="reloadToken"
        @count="onPanelCount('skills', $event)"
      />
      <McpPanel
        v-else-if="scope === 'mcp'"
        class="min-h-0 flex-1"
        :logged-in="session.loggedIn"
        @count="onPanelCount('mcp', $event)"
      />
    </section>

    <InstallPackagePanel
      :show="installOpen"
      :busy="packageBusy"
      :error="installError"
      @close="closeInstall"
      @files="onInstallFiles"
    />
    <PackageUiDialog
      :show="uiPkg != null"
      :pkg="uiPkg"
      @update:show="onUiShow"
      @changed="onPackageEnvSaved"
    />
  </div>
</template>
