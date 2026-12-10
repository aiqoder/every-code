<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { StoreItem, StoreVersion } from 'chengzi-agent-sdk'
import type { InstalledAgentPackage } from '@shared/local'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useMessage } from '@/components/ui/feedback'
import { listStoreAgents, compareStoreVersions } from '@/api/store'
import { installAgentPackageFile, type PackageInstallOutcome } from '@/api/packages'
import { readApiBase, readApiKey } from '@/lib/sessionConfig'
import InstallPackagePanel from './components/InstallPackagePanel.vue'
import { installStoreVersion } from './storeInstall'

/**
 * 智能体商店：管理员在后台上传 .cpk、写版本说明并发布，客户端只安装和更新。
 * 卡片不跳详情页，更新说明在弹窗里读；同时保留「拖入 .cpk」的本机安装入口。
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
const packages = ref<InstalledAgentPackage[]>([])
const loading = ref(true)
const errorText = ref('')
const filter = ref<Filter>('all')
const query = ref('')
const busySlug = ref('')

const notesOpen = ref(false)
const notesItem = ref<StoreItem | null>(null)
const notesVersion = ref<StoreVersion | null>(null)
const notesInstalled = ref('')
const confirmTarget = ref<StoreItem | null>(null)

const installOpen = ref(false)
const installError = ref('')
const installing = ref(false)

function installedOf(item: StoreItem): InstalledAgentPackage | undefined {
  return packages.value.find((pkg) => pkg.id === item.slug)
}

function hasUpdate(item: StoreItem): boolean {
  const pkg = installedOf(item)
  return !!pkg && !!item.latest && compareStoreVersions(item.latest.version, pkg.version) > 0
}

/**
 * 商店卡片图标：优先用服务端从最新版本包里解出来的那张；
 * 服务端下发相对路径时拼上 API 地址和 api_key，并带版本号避免缓存。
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
    const search = params.toString()
    return `${base}${icon}${search ? `?${search}` : ''}`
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
    packages.value = await window.api.local.listPackages()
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
  notesInstalled.value = installedOf(item)?.version || ''
  confirmTarget.value = forInstall || forUpdate ? item : null
  notesOpen.value = true
}

async function confirmInstall(): Promise<void> {
  const item = confirmTarget.value
  const version = notesVersion.value
  if (!item || !version) return
  busySlug.value = item.slug
  try {
    const outcome = await installStoreVersion(item.slug, version)
    notesOpen.value = false
    confirmTarget.value = null
    await loadPackages()
    emit('installed')
    message.success(`已安装「${outcome.agent.name}」`)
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

async function installDroppedFiles(files: File[]): Promise<void> {
  const accepted = files.filter((file) => /\.(cpk|agent)$/i.test(file.name))
  if (!accepted.length) {
    installError.value = '请选择 .cpk 或 .agent 文件'
    return
  }
  if (!window.api?.files?.pathForFile || !window.api.local.installPackageFile) {
    installError.value = '只能在桌面端安装'
    return
  }
  installing.value = true
  installError.value = ''
  try {
    let last: PackageInstallOutcome | null = null
    for (const file of accepted) {
      const filePath = window.api.files.pathForFile(file)
      if (!filePath) throw new Error('没有读到文件路径')
      last = await installAgentPackageFile(filePath)
    }
    installOpen.value = false
    await loadPackages()
    emit('installed')
    if (last) message.success(`已安装「${last.agent.name}」`)
  } catch (err) {
    installError.value = err instanceof Error ? err.message : '导入失败'
  } finally {
    installing.value = false
  }
}

function formatBytes(size: number): string {
  if (!size) return '-'
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function shortDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`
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

    <UiDialog
      :show="notesOpen"
      :title="notesItem ? `${notesItem.name} ${notesVersion?.version || ''} 更新说明` : '更新说明'"
      width="560px"
      @update:show="notesOpen = $event"
    >
      <div v-if="notesVersion" class="space-y-3 text-sm">
        <div class="flex flex-wrap items-center gap-2 font-mono text-xs">
          <span v-if="notesInstalled" class="text-[var(--ec-fg-muted)] line-through">{{
            notesInstalled
          }}</span>
          <span v-if="notesInstalled" class="text-[var(--ec-fg-muted)]">→</span>
          <span class="text-[var(--ec-accent)]">{{ notesVersion.version }}</span>
          <span class="ml-1 font-sans text-[var(--ec-fg-muted)]">
            · {{ formatBytes(notesVersion.size) }}
            <template v-if="notesVersion.publishedAt">
              · {{ shortDate(notesVersion.publishedAt) }} 发布
            </template>
          </span>
        </div>
        <p
          v-if="notesVersion.notes"
          class="whitespace-pre-wrap text-xs leading-6 text-[var(--ec-fg-muted)]"
        >
          {{ notesVersion.notes }}
        </p>
        <p v-else class="text-sm text-[var(--ec-fg-muted)]">这个版本没有填写更新说明。</p>
      </div>
      <p v-else class="text-sm text-[var(--ec-fg-muted)]">这个版本没有更新说明。</p>

      <template #footer>
        <button
          type="button"
          class="h-8 rounded-md border border-[var(--ec-field-border)] px-3 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="notesOpen = false"
        >
          关闭
        </button>
        <button
          v-if="confirmTarget"
          type="button"
          class="h-8 rounded-md bg-[var(--ec-accent)] px-3 text-xs text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
          :disabled="busySlug !== ''"
          @click="confirmInstall"
        >
          安装 {{ notesVersion?.version }}
        </button>
      </template>
    </UiDialog>

    <InstallPackagePanel
      :show="installOpen"
      :busy="installing"
      :error="installError"
      @close="installOpen = false"
      @files="installDroppedFiles"
    />
  </UiDialog>
</template>
