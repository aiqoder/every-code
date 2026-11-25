<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useDialog, useMessage } from '@/components/ui/feedback'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import type { LoopPackage } from '@shared/loop'
import type { AgentCapabilityState, StoreItem, StoreVersion } from '@shared/capability'
import { listStoreAgents } from '@/api/store'
import { removePackage } from '@/api/packages'
import { useSessionStore } from '@/stores/sessionStore'
import { syncPackageAgent } from '@/views/chat/syncPackage'
import InstallPackagePanel from './components/InstallPackagePanel.vue'
import StoreView from './StoreView.vue'
import VersionNotesDialog from './components/capability/VersionNotesDialog.vue'
import { updateHint } from './capabilityUi'
import { installStoreVersion } from './storeInstall'
import { readPreferredAgent, setPreferredAgent } from '@/lib/preferredAgent'

/**
 * 智能体列表：只有本机已安装的包，来源分「商店」和「本机导入」。
 * 点卡片上的「配置」进入 /agents/:id/config；有新版时卡片上给「更新」。
 */

const router = useRouter()
const message = useMessage()
const dialog = useDialog()
const session = useSessionStore()

const packages = ref<LoopPackage[]>([])
const states = ref<Record<string, AgentCapabilityState>>({})
const storeItems = ref<StoreItem[]>([])
const storeError = ref('')
const query = ref('')
const loading = ref(true)
const checking = ref(false)
const busyId = ref('')
const installOpen = ref(false)
/** 智能体商店弹窗：不再跳单独页面。 */
const storeOpen = ref(false)
const installError = ref('')
const installing = ref(false)

/**
 * 本机的默认智能体。智能体列表和聊天用的是同一个标识——包 id，
 * 所以建包 id 直接存下来即可，不需要再绕服务器主键。
 */
const preferred = ref(readPreferredAgent())

function isPreferred(pkg: LoopPackage): boolean {
  return preferred.value.packageId === pkg.id
}

function togglePreferred(pkg: LoopPackage): void {
  if (isPreferred(pkg)) {
    preferred.value = { agentId: '', packageId: '' }
    setPreferredAgent(preferred.value)
    message.success(`已取消「${pkg.name}」的默认设置`)
    return
  }
  preferred.value = { agentId: pkg.id, packageId: pkg.id }
  setPreferredAgent(preferred.value)
  message.success(`已把「${pkg.name}」设为默认，新建会话默认用它`)
}

const notesOpen = ref(false)
const notesItem = ref<StoreItem | null>(null)
const notesVersion = ref<StoreVersion | null>(null)
const notesInstalled = ref<string>('')
const pendingPkg = ref<LoopPackage | null>(null)

const shown = computed(() =>
  packages.value.filter((pkg) => {
    const text = query.value.trim().toLowerCase()
    if (!text) return true
    return `${pkg.name} ${pkg.id} ${pkg.description}`.toLowerCase().includes(text)
  })
)

const updateCount = computed(
  () => packages.value.filter((pkg) => updateHint(pkg, storeItems.value)).length
)

function countsOf(pkg: LoopPackage): string {
  const state = states.value[pkg.id]
  const boundTools = state?.tools.filter((item) => item.state !== 'orphan').length || 0
  const boundSkills = state?.skills.filter((item) => item.state !== 'orphan').length || 0
  const boundConnectors = state?.connectors.filter((item) => item.state !== 'orphan').length || 0
  const tools = pkg.tools.length + boundTools
  const skills = pkg.skills.length + boundSkills
  return `${tools} 工具 · ${skills} 技能${boundConnectors > 0 ? ` · ${boundConnectors} 连接器` : ''}`
}

function hintOf(pkg: LoopPackage): { item: StoreItem; latest: StoreVersion } | null {
  return updateHint(pkg, storeItems.value)
}

async function loadPackages(): Promise<void> {
  loading.value = true
  try {
    const home = await window.api?.loop?.listAgentHome?.()
    packages.value = Array.isArray(home?.packages) ? home.packages : []
    const api = window.api?.capability
    if (!api?.state) return
    const entries = await Promise.all(
      packages.value.map(async (pkg) => {
        try {
          return [pkg.id, await api.state(pkg.id)] as const
        } catch {
          return null
        }
      })
    )
    const map: Record<string, AgentCapabilityState> = {}
    for (const entry of entries) {
      if (entry) map[entry[0]] = entry[1]
    }
    states.value = map
  } finally {
    loading.value = false
  }
}

async function loadStore(): Promise<void> {
  storeError.value = ''
  try {
    storeItems.value = await listStoreAgents()
  } catch (err) {
    storeItems.value = []
    storeError.value = err instanceof Error ? err.message : '读取商店失败'
  }
}

async function boot(): Promise<void> {
  await Promise.all([loadPackages(), loadStore()])
}

async function checkUpdates(): Promise<void> {
  if (checking.value) return
  checking.value = true
  try {
    await loadStore()
    const count = updateCount.value
    if (storeError.value) message.warning(`商店暂时读不到：${storeError.value}`)
    else if (count > 0) message.info(`${count} 个智能体有更新`)
    else message.success('已是最新版本')
  } finally {
    checking.value = false
  }
}

function openConfig(pkg: LoopPackage): void {
  void router.push(`/agents/${encodeURIComponent(pkg.id)}/config`)
}

function openNotes(pkg: LoopPackage, forUpdate: boolean): void {
  const hint = hintOf(pkg)
  if (!hint) return
  notesItem.value = hint.item
  notesVersion.value = hint.latest
  notesInstalled.value = pkg.version
  pendingPkg.value = forUpdate ? pkg : null
  notesOpen.value = true
}

async function confirmUpdate(): Promise<void> {
  const pkg = pendingPkg.value
  const version = notesVersion.value
  const item = notesItem.value
  if (!pkg || !version || !item) return
  busyId.value = pkg.id
  try {
    // 更新只换 packages/<id>/<version>；agents/<id>/ 里的绑定与配置不动。
    await installStoreVersion(item.slug, version)
    notesOpen.value = false
    pendingPkg.value = null
    await loadPackages()
    message.success(`已更新到 ${version.version}；${pkg.id} 的绑定与用户配置保留`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新失败')
  } finally {
    busyId.value = ''
  }
}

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
    const reserved: string[] = []
    for (const file of accepted) {
      const filePath = window.api.files.pathForFile(file)
      if (!filePath) throw new Error('没有读到文件路径')
      await window.api.loop.installPackage(filePath, reserved)
    }
    installOpen.value = false
    await loadPackages()
    message.success('已安装，之后可直接配置或更新')
  } catch (err) {
    installError.value = err instanceof Error ? err.message : '安装失败'
  } finally {
    installing.value = false
  }
}

/**
 * 把本机这一份智能体上报到服务器：系统提示、工具、技能、头像等按包内容同步，
 * 服务端按 packageId 幂等落库，重复上报不会产生副本。
 */
async function publishPackage(pkg: LoopPackage): Promise<void> {
  if (busyId.value) return
  if (!session.loggedIn) {
    message.warning('请先在「设置」里登录服务器，再上报智能体')
    return
  }
  busyId.value = pkg.id
  try {
    const remoteId = await syncPackageAgent(pkg)
    if (remoteId !== pkg.remoteId && window.api?.loop?.setPackageRemoteId) {
      await window.api.loop.setPackageRemoteId(pkg.id, remoteId)
    }
    await loadPackages()
    message.success(`已上报「${pkg.name}」到服务器`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '上报失败')
  } finally {
    busyId.value = ''
  }
}

async function exportPackage(pkg: LoopPackage): Promise<void> {
  if (!window.api?.loop?.exportPackage || busyId.value) return
  busyId.value = pkg.id
  try {
    const dest = await window.api.loop.exportPackage(pkg.id)
    if (!dest) return
    const file = dest.split(/[\\/]/).pop() || dest
    message.success(`已输出 ${file}`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打包输出失败')
  } finally {
    busyId.value = ''
  }
}

function uninstall(pkg: LoopPackage): void {
  if (busyId.value) return
  dialog.warning({
    title: '卸载智能体',
    content: `卸载「${pkg.name}」？本机包和 agents/${pkg.id} 里的绑定、配置会一起删除。`,
    positiveText: '卸载',
    danger: true,
    onPositiveClick: async () => {
      busyId.value = pkg.id
      try {
        // 先清服务端登记，再删本机文件；服务端失败时本机还留着，可以重试。
        if (session.loggedIn) await removePackage(pkg.id)
        await window.api?.loop?.uninstallPackage?.(pkg.id)
        await loadPackages()
        message.success('已卸载')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '卸载失败')
      } finally {
        busyId.value = ''
      }
    }
  })
}

onMounted(() => {
  void boot()
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      class="window-drag flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">全部智能体</p>
      </div>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-2.5 text-xs text-[var(--ec-accent)] hover:brightness-110"
        @click="storeOpen = true"
      >
        <svg viewBox="0 0 16 16" class="h-3.5 w-3.5" fill="none" aria-hidden="true">
          <path
            d="M2.6 5.4h10.8l-.8 8.2h-9.2l-.8-8.2Z"
            stroke="currentColor"
            stroke-width="1.2"
            stroke-linejoin="round"
          />
          <path
            d="M5.4 5.4V4a2.6 2.6 0 0 1 5.2 0v1.4"
            stroke="currentColor"
            stroke-width="1.2"
            stroke-linecap="round"
          />
        </svg>
        智能体商店
      </button>
      <button
        type="button"
        class="h-7 shrink-0 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-50"
        :disabled="checking"
        @click="checkUpdates"
      >
        {{ checking ? '检查中…' : '检查更新' }}
      </button>
      <button
        type="button"
        class="h-7 shrink-0 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        @click="openInstall"
      >
        导入 .cpk
      </button>
      <input
        v-model="query"
        type="search"
        placeholder="搜索智能体"
        aria-label="搜索智能体"
        class="h-7 w-48 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <article
          v-for="pkg in shown"
          :key="pkg.id"
          class="group flex flex-col rounded-xl border border-[var(--ec-border)] px-3.5 py-3 ec-skin-raised"
        >
          <div class="flex items-start gap-2.5">
            <UiAvatar :name="pkg.name" :image="pkg.avatar" :size="36" />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-baseline gap-1.5">
                <span class="truncate text-sm font-medium">{{ pkg.name }}</span>
                <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">{{ pkg.version }}</span>
                <span
                  v-if="isPreferred(pkg)"
                  class="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-accent)]"
                >
                  默认
                </span>
              </div>
              <div class="mt-1 flex flex-wrap items-center gap-1.5">
                <span
                  class="rounded-full px-1.5 text-[11px]"
                  :class="
                    pkg.source === 'store'
                      ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
                      : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
                  "
                >
                  {{ pkg.source === 'store' ? '商店' : '本机导入' }}
                </span>
                <span
                  v-if="pkg.source === 'local'"
                  class="rounded-full px-1.5 text-[11px]"
                  :class="
                    pkg.remoteId
                      ? 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
                      : 'bg-[color-mix(in_srgb,var(--ec-attention)_16%,transparent)] text-[var(--ec-attention)]'
                  "
                >
                  {{ pkg.remoteId ? '已上报' : '未上报' }}
                </span>
                <button
                  v-if="hintOf(pkg)"
                  type="button"
                  class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_16%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                  @click="openNotes(pkg, false)"
                >
                  可更新 {{ hintOf(pkg)?.latest.version }}
                </button>
              </div>
              <p class="mt-1.5 line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]">
                {{ pkg.description || '暂无简介' }}
              </p>
            </div>
          </div>

          <div class="mt-auto flex items-center gap-2 border-t border-[var(--ec-border)] pt-2.5">
            <span class="min-w-0 flex-1 truncate text-[11px] text-[var(--ec-fg-muted)]">
              {{ countsOf(pkg) }}
            </span>
            <button
              v-if="hintOf(pkg)"
              type="button"
              class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-accent)] hover:bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] disabled:opacity-40"
              :disabled="busyId === pkg.id"
              :title="`更新到 v${hintOf(pkg)?.latest.version || ''}`"
              aria-label="更新智能体"
              @click="openNotes(pkg, true)"
            >
              <svg viewBox="0 0 16 16" class="h-3.5 w-3.5" fill="none" aria-hidden="true">
                <path
                  d="M8 3v7.2M5.1 7.4 8 10.2l2.9-2.8"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
                <path
                  d="M3.2 11.6v1.2a.8.8 0 0 0 .8.8h8a.8.8 0 0 0 .8-.8v-1.2"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linecap="round"
                />
              </svg>
            </button>
            <button
              type="button"
              class="h-7 shrink-0 rounded-md px-2 text-xs opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
              :class="
                isPreferred(pkg)
                  ? 'text-[var(--ec-accent)] hover:bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]'
                  : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
              "
              :title="isPreferred(pkg) ? '取消默认智能体' : '新建会话默认使用它'"
              :aria-label="isPreferred(pkg) ? '取消默认智能体' : '设为默认智能体'"
              @click="togglePreferred(pkg)"
            >
              {{ isPreferred(pkg) ? '取消默认' : '设为默认' }}
            </button>
            <button
              type="button"
              class="grid h-7 shrink-0 place-items-center rounded-md px-2 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
              title="配置工具、技能与连接器"
              aria-label="配置智能体"
              @click="openConfig(pkg)"
            >
              配置
            </button>
            <button
              v-if="pkg.source === 'local'"
              type="button"
              class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)] disabled:opacity-40"
              :disabled="busyId !== ''"
              :title="
                pkg.remoteId
                  ? '把最新配置重新上报到服务器'
                  : '把系统提示、工具、技能上报为服务器上的智能体'
              "
              aria-label="上报到服务器"
              @click="publishPackage(pkg)"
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
              class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-accent)] disabled:opacity-40"
              :disabled="busyId !== ''"
              title="打包输出 .cpk"
              aria-label="打包输出"
              @click="exportPackage(pkg)"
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
              class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_8%,transparent)] hover:text-[var(--ec-danger)] disabled:opacity-40"
              :disabled="busyId !== ''"
              title="卸载智能体"
              aria-label="卸载智能体"
              @click="uninstall(pkg)"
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
      </div>

      <p v-if="!loading && !shown.length" class="py-3 text-xs text-[var(--ec-fg-muted)]">
        {{
          query.trim() ? '没有匹配的智能体' : '还没有安装智能体，点右上「导入 .cpk」或去商店安装'
        }}
      </p>
      <p v-if="storeError" class="mt-3 text-xs leading-5 text-[var(--ec-attention)]">
        商店暂时读不到更新：{{ storeError }}
      </p>
    </div>

    <VersionNotesDialog
      v-model:show="notesOpen"
      :item="notesItem"
      :version="notesVersion"
      :installed-version="notesInstalled"
      :confirmable="pendingPkg != null"
      :busy="busyId !== ''"
      @confirm="confirmUpdate"
    />

    <InstallPackagePanel
      :show="installOpen"
      :busy="installing"
      :error="installError"
      @close="installOpen = false"
      @files="onInstallFiles"
    />

    <StoreView v-model:show="storeOpen" @installed="boot" />
  </div>
</template>
