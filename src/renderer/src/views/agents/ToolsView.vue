<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { LibraryToolView } from 'chengzi-agent-sdk'
import ChevronDownIcon from '@/components/icons/ChevronDownIcon.vue'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import SyncIcon from '@/components/icons/SyncIcon.vue'
import TrashTaperedIcon from '@/components/icons/TrashTaperedIcon.vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import type { LocalLibrary, LocalToolItem } from '@shared/local'
import {
  listBuiltinToolSettings,
  listServerTools,
  saveBuiltinToolSetting,
  type BuiltinToolSetting
} from '@/api/library'
import { syncTools, type SyncResult } from '@/api/sync'
import { sdkCall } from '@/lib/sdk'

/**
 * 工具页默认展示本机 &lt;数据根&gt;/tools 下的 *.js 工具；
 * 安装包内 tools 收进默认折叠的「安装包能力」。
 * 服务端记录只用来标「已同步」和删除时级联清理，不作为列表来源；
 * 连接器回传的 mcp__ 工具属于「连接器」页，这里不出现。
 */

const message = useMessage()
const dialog = useDialog()

const serverTools = ref<LibraryToolView[]>([])
const serverLoaded = ref(false)
const library = ref<LocalLibrary | null>(null)
const loading = ref(true)
const syncing = ref(false)
const errorText = ref('')
const query = ref('')
const lastSync = ref<SyncResult | null>(null)
const busy = ref('')
const packagesOpen = ref(false)
/** 内置工具（客户端实现、服务端定义）的账号级开关。 */
const builtinSettings = ref<BuiltinToolSetting[]>([])
const builtinError = ref('')
const builtinBusy = ref('')

const localTools = computed(() => library.value?.tools || [])

const serverByName = computed(() => {
  const map = new Map<string, LibraryToolView>()
  for (const item of serverTools.value) map.set(item.name, item)
  return map
})

/** 本机有、服务端还没有记录的工具。 */
const pendingTools = computed(() => {
  if (!serverLoaded.value) return []
  return localTools.value.filter(
    (item) => !item.packageId && !item.error && item.name && !serverByName.value.has(item.name)
  )
})

/** 搜索只过滤当前可见集合；安装包条目默认折叠，搜索时临时展开。 */
const matchedTools = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) return localTools.value
  return localTools.value.filter((item) =>
    `${item.name} ${item.description} ${item.path}`.toLowerCase().includes(text)
  )
})

const rootTools = computed(() => matchedTools.value.filter((item) => !item.packageId))
const packageTools = computed(() => matchedTools.value.filter((item) => !!item.packageId))
const packagesExpanded = computed(() => packagesOpen.value || query.value.trim() !== '')

type ToolRow =
  | { type: 'item'; key: string; item: LocalToolItem }
  | { type: 'package'; key: string; count: number }

const rows = computed<ToolRow[]>(() => {
  const out: ToolRow[] = rootTools.value.map((item) => ({
    type: 'item',
    key: item.id,
    item
  }))
  if (packageTools.value.length) {
    out.push({ type: 'package', key: 'package-header', count: packageTools.value.length })
    if (packagesExpanded.value) {
      out.push(
        ...packageTools.value.map((item) => ({
          type: 'item' as const,
          key: `package:${item.id}`,
          item
        }))
      )
    }
  }
  return out
})

const builtinRows = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) return builtinSettings.value
  return builtinSettings.value.filter((item) =>
    `${item.name} ${item.displayName} ${item.description}`.toLowerCase().includes(text)
  )
})

const disabledBuiltinCount = computed(
  () => builtinSettings.value.filter((item) => item.disabled).length
)

function togglePackages(): void {
  if (query.value.trim()) return
  packagesOpen.value = !packagesOpen.value
}

function serverOf(item: LocalToolItem): LibraryToolView | undefined {
  return serverByName.value.get(item.name)
}

async function loadServerIndex(): Promise<void> {
  try {
    serverTools.value = await listServerTools()
    serverLoaded.value = true
  } catch {
    // 服务端不可用不影响本机列表展示，只是没有同步状态。
  }
}

async function loadBuiltin(): Promise<void> {
  builtinError.value = ''
  try {
    builtinSettings.value = await listBuiltinToolSettings()
  } catch (err) {
    builtinError.value = err instanceof Error ? err.message : '读取内置工具设置失败'
  }
}

/**
 * 切换内置工具：先动本地状态立刻反馈，服务端拒绝时再掀回去。
 * 关掉后模型在下一轮对话就看不到这个工具（对话级生效，不用重开）。
 */
async function toggleBuiltin(item: BuiltinToolSetting, enabled: boolean): Promise<void> {
  if (builtinBusy.value) return
  builtinBusy.value = item.name
  const previous = item.disabled
  item.disabled = !enabled
  try {
    await saveBuiltinToolSetting(item.name, !enabled)
    message.success(
      enabled
        ? `已启用「${item.displayName || item.name}」`
        : `已停用「${item.displayName || item.name}」`
    )
  } catch (err) {
    item.disabled = previous
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    builtinBusy.value = ''
  }
}

async function load(): Promise<void> {
  loading.value = true
  errorText.value = ''
  try {
    library.value = await window.api.local.library()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取工具失败'
  } finally {
    loading.value = false
  }
  void loadServerIndex()
  void loadBuiltin()
}

async function sync(): Promise<void> {
  if (syncing.value) return
  syncing.value = true
  lastSync.value = null
  try {
    lastSync.value = await syncTools()
    await load()
    const result = lastSync.value
    if (!result.failed) {
      message.success(`同步完成：新增 ${result.created}，更新 ${result.updated}`)
    } else {
      message.warning(`同步完成但有 ${result.failed} 个失败`)
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '同步失败')
  } finally {
    syncing.value = false
  }
}

async function openDir(): Promise<void> {
  try {
    await window.api.local.openDir('tools')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打开目录失败')
  }
}

async function findServerTool(name: string): Promise<LibraryToolView | undefined> {
  if (!serverLoaded.value) await loadServerIndex()
  return serverByName.value.get(name)
}

function remove(item: LocalToolItem): void {
  if (busy.value) return
  dialog.warning({
    title: '删除工具',
    content: `删除「${item.name}」？会先删服务端记录（如有），再删本机 ${item.id}.js；服务端拒绝（例如仍有智能体在用）时本机文件保留。`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      busy.value = item.id
      try {
        const record = await findServerTool(item.name)
        if (record) await sdkCall((client) => client.tools.remove(record.id), { method: 'write' })
        await window.api.local.remove('tools', item.id)
        await load()
        message.success('已删除工具')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除失败')
      } finally {
        busy.value = ''
      }
    }
  })
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      class="window-drag flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">工具</p>
        <p class="truncate text-[11px] text-[var(--ec-fg-muted)]">
          默认展示本机 tools/*.js · 安装包内工具默认折叠 · 连接器工具在「连接器」页
        </p>
      </div>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-2.5 text-xs text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-50"
        :disabled="syncing"
        @click="sync"
      >
        <SyncIcon class="h-3.5 w-3.5" :class="{ 'animate-spin': syncing }" />
        {{ syncing ? '同步中…' : '同步到服务端' }}
      </button>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        title="打开本机工具目录"
        @click="openDir"
      >
        <FolderIcon class="h-3.5 w-3.5" />
        打开目录
      </button>
      <input
        v-model="query"
        type="search"
        placeholder="搜索工具"
        aria-label="搜索工具"
        class="h-7 w-44 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <p
        v-if="errorText"
        class="mb-3 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger)]"
      >
        {{ errorText }}
      </p>

      <p
        v-if="lastSync && (lastSync.errors.length || lastSync.created || lastSync.updated)"
        class="mb-3 rounded-md border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-3 py-2 text-xs leading-5 text-[var(--ec-fg-muted)]"
      >
        上次同步：新增 {{ lastSync.created }}，更新 {{ lastSync.updated }}，失败
        {{ lastSync.failed }}
        <span
          v-for="(item, index) in lastSync.errors"
          :key="index"
          class="block text-[var(--ec-attention)]"
        >
          {{ item }}
        </span>
      </p>

      <div
        v-if="pendingTools.length"
        class="mb-3 rounded-md border border-[color-mix(in_srgb,var(--ec-attention)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-attention)_12%,transparent)] px-3 py-2 text-xs text-[var(--ec-attention)]"
      >
        本机还有 {{ pendingTools.length }} 个工具未同步：{{
          pendingTools.map((item) => item.name).join('、')
        }}
      </div>

      <!-- 区块: 内置工具（账号级开关）· .tools-builtin -->
      <div v-if="builtinSettings.length || builtinError" class="tools-builtin">
        <header
          class="tools-builtin__head flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3.5 py-2.5"
        >
          <span class="text-xs font-medium">内置工具</span>
          <span class="text-[11px] text-[var(--ec-fg-muted)]">
            账号级开关 · 关掉后模型在下一轮对话看不到它
          </span>
          <span class="ml-auto text-[11px] text-[var(--ec-fg-muted)]">
            {{ builtinSettings.length }} 个 · 已停用 {{ disabledBuiltinCount }}
          </span>
        </header>
        <p
          v-if="builtinError"
          class="border-t border-[var(--ec-border)] px-3.5 py-2.5 text-xs text-[var(--ec-danger)]"
        >
          读取失败：{{ builtinError }}
        </p>
        <div v-else class="divide-y divide-[var(--ec-border)]">
          <div
            v-for="item in builtinRows"
            :key="item.name"
            class="tools-builtin__row flex items-start gap-3 border-t border-[var(--ec-border)] px-3.5 py-2.5 first:border-t-0"
          >
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-baseline gap-1.5">
                <span class="text-xs font-medium">{{ item.displayName || item.name }}</span>
                <span class="font-mono text-[11px] text-[var(--ec-fg-muted)]">{{ item.name }}</span>
                <span
                  v-if="item.disabled"
                  class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                  >已停用</span
                >
              </div>
              <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                {{ item.description || '暂无简介' }}
              </p>
            </div>
            <UiSwitch
              size="small"
              class="mt-0.5 shrink-0"
              :value="!item.disabled"
              :disabled="builtinBusy === item.name"
              :aria-label="item.disabled ? `启用 ${item.name}` : `停用 ${item.name}`"
              @update:value="(value) => toggleBuiltin(item, value)"
            />
          </div>
          <p v-if="!builtinRows.length" class="px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]">
            没有匹配的内置工具
          </p>
        </div>
      </div>

      <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
        <div v-if="rows.length" class="divide-y divide-[var(--ec-border)]">
          <template v-for="row in rows" :key="row.key">
            <button
              v-if="row.type === 'package'"
              type="button"
              class="flex w-full items-center gap-2 px-3.5 py-2.5 text-left hover:bg-[color-mix(in_srgb,var(--ec-fg)_4%,transparent)]"
              :aria-expanded="packagesExpanded ? 'true' : 'false'"
              @click="togglePackages"
            >
              <ChevronDownIcon
                class="h-3.5 w-3.5 shrink-0 text-[var(--ec-fg-muted)] transition-transform"
                :class="{ '-rotate-90': !packagesExpanded }"
              />
              <span class="text-xs font-medium">安装包能力</span>
              <span
                class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                >{{ row.count }}</span
              >
              <span class="text-[11px] text-[var(--ec-fg-muted)]">默认折叠 · 只读</span>
              <span class="ml-auto text-[11px] text-[var(--ec-fg-muted)]">
                {{ query.trim() ? '搜索中自动展开' : packagesExpanded ? '收起' : '展开' }}
              </span>
            </button>
            <div v-else class="flex items-start gap-3 px-3.5 py-2.5">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-baseline gap-1.5">
                  <span class="font-mono text-xs">{{ row.item.name || row.item.id }}</span>
                  <span
                    v-if="serverLoaded && serverOf(row.item)"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-success)]"
                    >已同步</span
                  >
                  <span
                    v-else-if="serverLoaded && !row.item.error"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                    >未同步</span
                  >
                  <span
                    v-if="row.item.error"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-danger)]"
                    >读取失败</span
                  >
                  <span v-if="row.item.toolVersion" class="text-[11px] text-[var(--ec-fg-muted)]"
                    >v{{ row.item.toolVersion }}</span
                  >
                  <span
                    v-if="serverOf(row.item)?.usedBy"
                    class="text-[11px] text-[var(--ec-fg-muted)]"
                    >{{ serverOf(row.item)?.usedBy }} 个智能体在用</span
                  >
                </div>
                <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                  {{ row.item.description || row.item.error || '暂无简介' }}
                </p>
                <p class="mt-0.5 truncate font-mono text-[11px] text-[var(--ec-fg-muted)]">
                  {{ row.item.path }}
                </p>
              </div>
              <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">
                {{ row.item.parameters.length }} 参数
              </span>
              <button
                type="button"
                class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_8%,transparent)] hover:text-[var(--ec-danger)] disabled:opacity-40"
                :disabled="busy !== '' || row.item.readonly"
                :title="row.item.readonly ? '来自安装包，请卸载或升级该安装包' : '删除工具'"
                :aria-label="row.item.readonly ? '来自安装包，不能单独删除' : '删除工具'"
                @click="remove(row.item)"
              >
                <TrashTaperedIcon class="h-3.5 w-3.5" />
              </button>
            </div>
          </template>
        </div>
        <p v-else class="px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]">
          {{
            loading
              ? '读取中…'
              : query.trim()
                ? '没有匹配的工具'
                : '本机 tools 目录还没有工具，点「打开目录」添加'
          }}
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
/*
 * 内置工具区块（账号级开关）：删掉整块时，模板里 .tools-builtin 那一段和这条规则一起删。
 * 这里只放这个区块自己的盒子样式，子元素布局仍用工具类。
 */
.tools-builtin {
  margin-bottom: 16px;
  overflow: hidden;
  border: 1px solid var(--ec-border);
  border-radius: 12px;
}
</style>
