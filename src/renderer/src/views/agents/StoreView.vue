<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useMessage } from '@/components/ui/feedback'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import type { LoopPackage } from '@shared/loop'
import type { StoreItem, StoreVersion } from '@shared/capability'
import { listStoreAgents } from '@/api/store'
import { readApiBase, readApiKey } from '@/lib/sessionConfig'
import InstallPackagePanel from './components/InstallPackagePanel.vue'
import VersionNotesDialog from './components/capability/VersionNotesDialog.vue'
import { formatBytes, shortDate, versionGreater } from './capabilityUi'
import { installStoreVersion } from './storeInstall'

/**
 * 智能体商店：以弹窗形式打开，不再单独占一个页面。
 * 服务端管理员上传 .cpk 并写版本更新说明，客户端只安装和更新。
 * 卡片不跳详情页，更新说明在弹窗里读。
 */

type Filter = 'all' | 'available' | 'installed' | 'update'

const props = withDefaults(defineProps<{ show?: boolean }>(), { show: false })

const emit = defineEmits<{
  'update:show': [value: boolean]
  /** 装/更新完成：列表页据此重新读本机包。 */
  installed: []
}>()

const filters: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'available', label: '可安装' },
  { key: 'installed', label: '已安装' },
  { key: 'update', label: '可更新' }
]

const message = useMessage()

const items = ref<StoreItem[]>([])
const packages = ref<LoopPackage[]>([])
const loading = ref(true)
const errorText = ref('')
const filter = ref<Filter>('all')
const query = ref('')
const busySlug = ref('')
const installOpen = ref(false)
const installError = ref('')
const installing = ref(false)

const notesOpen = ref(false)
const notesItem = ref<StoreItem | null>(null)
const notesVersion = ref<StoreVersion | null>(null)
const notesInstalled = ref('')
const confirmTarget = ref<StoreItem | null>(null)

function installedOf(item: StoreItem): LoopPackage | undefined {
  return (
    packages.value.find((pkg) => pkg.id === item.slug) ||
    packages.value.find((pkg) => pkg.name === item.name)
  )
}

function hasUpdate(item: StoreItem): boolean {
  const pkg = installedOf(item)
  return !!pkg && !!item.latest && versionGreater(item.latest.version, pkg.version)
}

/**
 * 商店卡片图标：优先用服务端从最新版本包里解出来的那张，和安装后看到的是同一张；
 * 服务端没图（老版本服务端或包里没头像）时退回本机已装包的头像，最后才是首字母占位。
 * 服务端下发的是相对接口路径（/store/agents/xxx/icon），拼上 API 地址和 api_key，
 * 换版本时带上版本号，避免浏览器拿旧图缓存。
 */
function iconOf(item: StoreItem): string {
  const icon = (item.icon || '').trim()
  if (icon.startsWith('data:') || /^https?:\/\//i.test(icon)) return icon
  if (icon.startsWith('/')) {
    const base = readApiBase().replace(/\/+$/, '')
    const params = new URLSearchParams()
    const key = readApiKey()
    if (key) params.set('api_key', key)
    if (item.latest?.version) params.set('v', item.latest.version)
    const query = params.toString()
    return `${base}${icon}${query ? `?${query}` : ''}`
  }
  if (icon) return icon
  return installedOf(item)?.avatar || ''
}

const counts = computed(() => ({
  all: items.value.length,
  available: items.value.filter((item) => !installedOf(item)).length,
  installed: items.value.filter((item) => installedOf(item)).length,
  update: items.value.filter((item) => hasUpdate(item)).length
}))

const shown = computed(() =>
  items.value.filter((item) => {
    const pkg = installedOf(item)
    if (filter.value === 'available' && pkg) return false
    if (filter.value === 'installed' && !pkg) return false
    if (filter.value === 'update' && !hasUpdate(item)) return false
    const text = query.value.trim().toLowerCase()
    if (!text) return true
    return `${item.name} ${item.slug} ${item.description}`.toLowerCase().includes(text)
  })
)

async function loadStore(): Promise<void> {
  loading.value = true
  errorText.value = ''
  try {
    items.value = await listStoreAgents()
  } catch (err) {
    items.value = []
    errorText.value =
      err instanceof Error ? err.message : '读不到商店列表，检查服务器地址或登录状态'
  } finally {
    loading.value = false
  }
}

async function loadPackages(): Promise<void> {
  try {
    const home = await window.api?.loop?.listAgentHome?.()
    packages.value = Array.isArray(home?.packages) ? home.packages : []
  } catch {
    packages.value = []
  }
}

async function boot(): Promise<void> {
  await Promise.all([loadStore(), loadPackages()])
}

function openNotes(item: StoreItem, forInstall: boolean, forUpdate: boolean): void {
  const latest = item.latest
  if (!latest) {
    message.warning('这个智能体还没有已发布的版本')
    return
  }
  notesItem.value = item
  notesVersion.value = latest
  const pkg = installedOf(item)
  notesInstalled.value = pkg?.version || ''
  confirmTarget.value = forInstall || forUpdate ? item : null
  notesOpen.value = true
}

async function confirmInstall(): Promise<void> {
  const item = confirmTarget.value
  const version = notesVersion.value
  if (!item || !version) return
  busySlug.value = item.slug
  try {
    await installStoreVersion(item.slug, version)
    notesOpen.value = false
    confirmTarget.value = null
    await loadPackages()
    emit('installed')
    const pkg = installedOf(item)
    message.success(
      pkg
        ? `已安装「${item.name} ${version.version}」`
        : `已安装「${item.name} ${version.version}」，刷新后可见`
    )
  } catch (err) {
    message.error(err instanceof Error ? err.message : '安装失败')
  } finally {
    busySlug.value = ''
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
    for (const file of accepted) {
      const filePath = window.api.files.pathForFile(file)
      if (!filePath) throw new Error('没有读到文件路径')
      await window.api.loop.installPackage(filePath, [])
    }
    installOpen.value = false
    await loadPackages()
    message.success('已从本机导入，之后可在其他智能体里更新或卸载')
  } catch (err) {
    installError.value = err instanceof Error ? err.message : '导入失败'
  } finally {
    installing.value = false
  }
}

// 弹窗每次打开都重新拉一次商店列表和本机包，看到的就是最新状态。
watch(
  () => props.show,
  (show) => {
    if (show) void boot()
  }
)
</script>

<template>
  <UiDialog
    :show="show"
    title="智能体商店"
    width="980px"
    @update:show="emit('update:show', $event)"
  >
    <div class="flex max-h-[72vh] min-h-[320px] flex-col">
      <div class="flex shrink-0 flex-wrap items-center gap-1.5 pb-3">
        <button
          v-for="option in filters"
          :key="option.key"
          type="button"
          class="h-7 rounded-full border px-2.5 text-xs"
          :class="
            filter === option.key
              ? 'border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
              : 'border-[var(--ec-border)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          @click="filter = option.key"
        >
          {{ option.label }} {{ counts[option.key] }}
        </button>
        <span class="flex-1" />
        <button
          type="button"
          class="h-7 shrink-0 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          :disabled="loading"
          @click="loadStore"
        >
          刷新列表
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
          placeholder="搜索商店"
          aria-label="搜索商店"
          class="h-7 w-40 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
        />
      </div>

      <p
        v-if="errorText"
        class="mb-3 shrink-0 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger)]"
      >
        {{ errorText }}
      </p>

      <div class="min-h-0 flex-1 overflow-auto">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="item in shown"
            :key="item.id"
            class="flex flex-col rounded-xl border border-[var(--ec-border)] ec-skin-raised px-3.5 py-3"
          >
            <div class="flex items-start gap-2.5">
              <UiAvatar :name="item.name" :image="iconOf(item)" :size="36" />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-baseline gap-1.5">
                  <span class="truncate text-sm font-medium">{{ item.name }}</span>
                  <span class="shrink-0 text-xs text-[var(--ec-fg-muted)]">{{
                    item.latest?.version
                  }}</span>
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-1.5">
                  <span
                    v-if="installedOf(item)"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-success)]"
                  >
                    已安装 {{ installedOf(item)?.version }}
                  </span>
                  <span
                    v-if="hasUpdate(item)"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_16%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                  >
                    可更新
                  </span>
                  <span
                    v-if="!installedOf(item)"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-accent)]"
                  >
                    可安装
                  </span>
                </div>
                <p
                  class="mt-1.5 line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]"
                  :title="item.description"
                >
                  {{ item.description || '暂无简介' }}
                </p>
                <p class="mt-1.5 truncate text-[11px] text-[var(--ec-fg-muted)]">
                  {{ item.author || '官方' }} · {{ formatBytes(item.latest?.size || 0) }}
                  <template v-if="item.latest?.publishedAt">
                    · {{ shortDate(item.latest.publishedAt) }} 发布
                  </template>
                </p>
              </div>
            </div>

            <div class="mt-3 flex items-center gap-2 border-t border-[var(--ec-border)] pt-2.5">
              <button
                type="button"
                class="min-w-0 truncate text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                @click="openNotes(item, false, false)"
              >
                更新说明
              </button>
              <span class="flex-1" />
              <button
                v-if="!installedOf(item)"
                type="button"
                class="h-7 shrink-0 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-3 text-[11px] text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-50"
                :disabled="busySlug === item.slug || !item.latest"
                @click="openNotes(item, true, false)"
              >
                安装
              </button>
              <button
                v-else-if="hasUpdate(item)"
                type="button"
                class="h-7 shrink-0 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-2.5 text-[11px] text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-50"
                :disabled="busySlug === item.slug"
                @click="openNotes(item, false, true)"
              >
                更新到 {{ item.latest?.version }}
              </button>
              <button
                v-else
                type="button"
                class="h-7 shrink-0 rounded-md border border-[var(--ec-border)] px-3 text-[11px] text-[var(--ec-fg-muted)]"
                disabled
              >
                已安装
              </button>
            </div>
          </article>
        </div>

        <p
          v-if="!loading && !shown.length && !errorText"
          class="py-3 text-xs text-[var(--ec-fg-muted)]"
        >
          {{ query.trim() ? '没有匹配的智能体' : '商店里暂时没有可安装的智能体' }}
        </p>
      </div>
    </div>

    <VersionNotesDialog
      v-model:show="notesOpen"
      :item="notesItem"
      :version="notesVersion"
      :installed-version="notesInstalled"
      :confirmable="confirmTarget != null"
      :busy="busySlug !== ''"
      @confirm="confirmInstall"
    />

    <InstallPackagePanel
      :show="installOpen"
      :busy="installing"
      :error="installError"
      @close="installOpen = false"
      @files="onInstallFiles"
    />
  </UiDialog>
</template>
