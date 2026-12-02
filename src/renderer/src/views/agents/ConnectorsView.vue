<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { McpServerView, McpToolView } from 'chengzi-agent-sdk'
import ChevronDownIcon from '@/components/icons/ChevronDownIcon.vue'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import SyncIcon from '@/components/icons/SyncIcon.vue'
import TrashTaperedIcon from '@/components/icons/TrashTaperedIcon.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import type { LocalLibrary, LocalMcpItem } from '@shared/local'
import { listServerMcpServers, ownedByMe } from '@/api/library'
import { syncMcp, type SyncResult } from '@/api/sync'
import { sdkCall } from '@/lib/sdk'
import ConnectorEditorDialog from './components/capability/ConnectorEditorDialog.vue'

/**
 * 连接器页：服务端 MCP Server 是权威数据；本机 <数据根>/mcp/<slug>.json 是同步源。
 * 同步会先在本机连接一次，成功后把工具目录回传服务端。
 */

const message = useMessage()
const dialog = useDialog()

const servers = ref<McpServerView[]>([])
/** 每台连接器回传的工具目录：服务端有，不依赖本机是否装过。 */
const toolsByServer = ref<Record<number, McpToolView[]>>({})
const toolsLoading = ref<Record<number, boolean>>({})
const toolsError = ref<Record<number, string>>({})
/** 哪几台连接器展开了工具列表。 */
const expanded = ref<Record<number, boolean>>({})
const library = ref<LocalLibrary | null>(null)
const loading = ref(true)
const syncing = ref(false)
const errorText = ref('')
const query = ref('')
const lastSync = ref<SyncResult | null>(null)
const busy = ref('')

const editorOpen = ref(false)
const editorSlug = ref('')
const editorCreate = ref(false)

const localBySlug = computed(() => {
  const map = new Map<string, LocalMcpItem>()
  for (const item of library.value?.mcp || []) map.set(item.slug, item)
  return map
})

const localByName = computed(() => {
  const map = new Map<string, LocalMcpItem>()
  for (const item of library.value?.mcp || []) {
    if (item.name) map.set(item.name, item)
  }
  return map
})

const serverSlugs = computed(() => new Set(servers.value.map((item) => item.slug)))

/** 本机有配置、服务端还没登记的条目。 */
const pendingItems = computed(() =>
  (library.value?.mcp || []).filter((item) => !item.error && !serverSlugs.value.has(item.slug))
)

const shown = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) return servers.value
  return servers.value.filter((item) => {
    const local = localOf(item)
    return `${item.name} ${item.slug} ${item.description} ${local?.description || ''}`
      .toLowerCase()
      .includes(text)
  })
})

function localOf(item: McpServerView): LocalMcpItem | undefined {
  return localBySlug.value.get(item.slug) || localByName.value.get(item.name)
}

function isMine(item: McpServerView): boolean {
  return ownedByMe(item)
}

function targetOf(server: McpServerView): string {
  return [server.transport, server.command || server.url].filter(Boolean).join(' · ')
}

function localTarget(item: LocalMcpItem): string {
  const config = item.config
  if (!config) return item.error || '配置无法解析'
  return [config.transport, config.command || config.url].filter(Boolean).join(' · ')
}

function toolsOf(server: McpServerView): McpToolView[] {
  return toolsByServer.value[server.id] || []
}

/** 工具目录按需拉取：展开哪台才请求哪台，页面进来不会因为目录多而卡住。 */
async function loadTools(server: McpServerView): Promise<void> {
  if (toolsByServer.value[server.id] || toolsLoading.value[server.id]) return
  toolsLoading.value = { ...toolsLoading.value, [server.id]: true }
  toolsError.value = { ...toolsError.value, [server.id]: '' }
  try {
    const tools = await sdkCall((client) => client.mcpServers.listTools(server.id))
    toolsByServer.value = { ...toolsByServer.value, [server.id]: tools }
  } catch (err) {
    toolsError.value = {
      ...toolsError.value,
      [server.id]: err instanceof Error ? err.message : '读取工具目录失败'
    }
  } finally {
    toolsLoading.value = { ...toolsLoading.value, [server.id]: false }
  }
}

async function toggleExpand(server: McpServerView): Promise<void> {
  const next = !expanded.value[server.id]
  expanded.value = { ...expanded.value, [server.id]: next }
  if (next) await loadTools(server)
}

/** 工具输入参数的顶层字段数，和服务端 MCP 页的统计口径一致。 */
function paramCount(schema: unknown): number {
  if (!schema || typeof schema !== 'object') return 0
  const props = (schema as { properties?: Record<string, unknown> }).properties
  return props && typeof props === 'object' ? Object.keys(props).length : 0
}

async function load(): Promise<void> {
  loading.value = true
  errorText.value = ''
  try {
    const [list, local] = await Promise.all([listServerMcpServers(), window.api.local.library()])
    servers.value = list
    library.value = local
    // 工具目录按连接器懒加载，这里只清掉旧缓存；已展开的重拉一遍。
    toolsByServer.value = {}
    toolsError.value = {}
    toolsLoading.value = {}
    for (const server of list) {
      if (expanded.value[server.id]) void loadTools(server)
    }
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取连接器失败'
  } finally {
    loading.value = false
  }
}

async function sync(silent = false, force = true): Promise<void> {
  if (syncing.value) return
  syncing.value = true
  lastSync.value = null
  try {
    lastSync.value = await syncMcp(force)
    await load()
    const result = lastSync.value
    if (!silent) {
      if (result.failed) {
        message.warning(`同步完成但有 ${result.failed} 个失败`)
      } else {
        const parts = [`新增 ${result.created}`, `更新 ${result.updated}`]
        if (result.deleted) parts.push(`删除 ${result.deleted}`)
        message.success(`同步完成：${parts.join('，')}`)
      }
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '同步失败')
  } finally {
    syncing.value = false
  }
}

async function openDir(): Promise<void> {
  try {
    await window.api.local.openDir('mcp')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打开目录失败')
  }
}

function createConnector(): void {
  editorCreate.value = true
  editorSlug.value = ''
  editorOpen.value = true
}

function editConnector(item: LocalMcpItem): void {
  editorCreate.value = false
  editorSlug.value = item.slug
  editorOpen.value = true
}

function editServer(server: McpServerView): void {
  const local = localOf(server)
  if (!local) {
    message.warning('本机没有对应配置，先在 mcp 目录补一个 JSON 再编辑')
    return
  }
  editConnector(local)
}

function removeServer(item: McpServerView): void {
  if (!isMine(item) || busy.value) return
  const local = localOf(item)
  dialog.warning({
    title: '删除连接器',
    content: local
      ? `删除「${item.name}」？会先删服务端 Server，再删本机 mcp/${local.slug}.json；服务端拒绝时本机文件保留。`
      : `「${item.name}」在本机已不存在，只删除服务端 Server？`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      busy.value = item.slug
      try {
        await sdkCall((client) => client.mcpServers.remove(item.id), { method: 'write' })
        if (local) await window.api.local.remove('mcp', local.slug)
        // 关掉主进程里这条连接，避免目录缓存残留。
        await window.api.local.syncMcp(true).catch(() => undefined)
        await load()
        message.success('已删除连接器')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除失败')
      } finally {
        busy.value = ''
      }
    }
  })
}

function removeLocal(item: LocalMcpItem): void {
  if (busy.value) return
  dialog.warning({
    title: '删除本机配置',
    content: `删除本机 mcp/${item.slug}.json？服务端没有对应记录，只删本地文件。`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      busy.value = item.slug
      try {
        await window.api.local.remove('mcp', item.slug)
        await window.api.local.syncMcp(true).catch(() => undefined)
        await load()
        message.success('已删除本机配置')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除失败')
      } finally {
        busy.value = ''
      }
    }
  })
}

function onSaved(): void {
  // 新建/修改后立刻重连并回传工具目录：服务端工具库随之增删改，不用再手点同步。
  void sync(true, false)
}

onMounted(() => {
  void load()
  // 打开页面即对账一次：本机文件被外部删掉时，服务端对应 Server 与工具一起清掉。
  void sync(true, false)
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      class="window-drag flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">连接器</p>
        <p class="truncate text-[11px] text-[var(--ec-fg-muted)]">
          服务端 MCP Server · 本机同步源 mcp/&lt;slug&gt;.json
        </p>
      </div>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-2.5 text-xs text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-50"
        :disabled="syncing"
        @click="sync()"
      >
        <SyncIcon class="h-3.5 w-3.5" :class="{ 'animate-spin': syncing }" />
        {{ syncing ? '同步中…' : '同步到服务端' }}
      </button>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        title="打开本机 MCP 配置目录"
        @click="openDir"
      >
        <FolderIcon class="h-3.5 w-3.5" />
        打开目录
      </button>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        @click="createConnector"
      >
        <PlusIcon class="h-3.5 w-3.5" />
        新增
      </button>
      <input
        v-model="query"
        type="search"
        placeholder="搜索连接器"
        aria-label="搜索连接器"
        class="h-7 w-40 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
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
        v-if="
          lastSync &&
          (lastSync.errors.length || lastSync.created || lastSync.updated || lastSync.deleted)
        "
        class="mb-3 rounded-md border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-3 py-2 text-xs leading-5 text-[var(--ec-fg-muted)]"
      >
        上次同步：新增 {{ lastSync.created }}，更新 {{ lastSync.updated }}，删除
        {{ lastSync.deleted }}，失败 {{ lastSync.failed }}
        <span
          v-for="(item, index) in lastSync.errors"
          :key="index"
          class="block text-[var(--ec-attention)]"
        >
          {{ item }}
        </span>
      </p>

      <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
        <div v-if="shown.length" class="divide-y divide-[var(--ec-border)]">
          <div v-for="item in shown" :key="item.id" class="px-3.5 py-2.5">
            <div class="flex cursor-pointer items-start gap-3" @click="toggleExpand(item)">
              <button
                type="button"
                class="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
                :aria-expanded="expanded[item.id] ? 'true' : 'false'"
                :aria-label="expanded[item.id] ? '收起工具列表' : '展开工具列表'"
                @click.stop="toggleExpand(item)"
              >
                <ChevronDownIcon
                  class="h-3.5 w-3.5 transition-transform"
                  :class="{ '-rotate-90': !expanded[item.id] }"
                />
              </button>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-baseline gap-1.5">
                  <span class="text-sm">{{ item.name }}</span>
                  <span class="font-mono text-[11px] text-[var(--ec-fg-muted)]">{{
                    item.slug
                  }}</span>
                  <span
                    class="rounded-full px-1.5 text-[11px]"
                    :class="
                      item.status === 'connected' || item.toolCount > 0
                        ? 'bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] text-[var(--ec-success)]'
                        : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
                    "
                  >
                    {{ Math.max(item.toolCount, toolsOf(item).length) }} 个工具
                  </span>
                  <span
                    v-if="localOf(item)"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-success)]"
                    >本机有配置</span
                  >
                  <span
                    v-else
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                    >本机无配置</span
                  >
                  <span
                    v-if="!item.enabled"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                    >未启用</span
                  >
                </div>
                <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                  {{ item.description || targetOf(item) }}
                </p>
                <p
                  v-if="localOf(item)"
                  class="mt-0.5 truncate font-mono text-[11px] text-[var(--ec-fg-muted)]"
                >
                  {{ localOf(item)?.path }}
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1" @click.stop>
                <button
                  type="button"
                  class="h-7 rounded-md px-2 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                  @click="editServer(item)"
                >
                  编辑
                </button>
                <button
                  v-if="isMine(item)"
                  type="button"
                  class="grid h-7 w-7 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_8%,transparent)] hover:text-[var(--ec-danger)] disabled:opacity-40"
                  :disabled="busy !== ''"
                  title="删除连接器"
                  aria-label="删除连接器"
                  @click="removeServer(item)"
                >
                  <TrashTaperedIcon class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div v-if="expanded[item.id]" class="mt-2 border-t border-[var(--ec-border)] pt-2 pl-8">
              <p v-if="toolsLoading[item.id]" class="text-[11px] text-[var(--ec-fg-muted)]">
                正在读取工具目录…
              </p>
              <p v-else-if="toolsError[item.id]" class="text-[11px] text-[var(--ec-danger)]">
                {{ toolsError[item.id] }}
              </p>
              <template v-else>
                <p class="mb-1.5 text-[11px] text-[var(--ec-fg-muted)]">
                  工具 {{ toolsOf(item).length }} 个 · 目录来自服务端，不需要在本机安装
                </p>
                <div v-if="toolsOf(item).length" class="space-y-1">
                  <div
                    v-for="tool in toolsOf(item)"
                    :key="tool.id"
                    class="rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-2.5 py-2"
                  >
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="font-mono text-xs">{{ tool.name }}</span>
                      <span class="truncate font-mono text-[11px] text-[var(--ec-fg-muted)]">{{
                        tool.modelName
                      }}</span>
                      <span
                        v-if="!tool.enabled"
                        class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                        >停用</span
                      >
                      <span class="ml-auto shrink-0 text-[11px] text-[var(--ec-fg-muted)]"
                        >{{ paramCount(tool.inputSchema) }} 个参数</span
                      >
                    </div>
                    <p class="mt-0.5 line-clamp-2 text-[11px] text-[var(--ec-fg-muted)]">
                      {{ tool.description || '无说明' }}
                    </p>
                  </div>
                </div>
                <p v-else class="text-[11px] text-[var(--ec-fg-muted)]">
                  {{
                    item.toolCount ? '该服务的工具目录暂时读不到。' : '该服务还没有回传工具目录。'
                  }}
                </p>
              </template>
            </div>
          </div>
        </div>
        <p v-else class="px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]">
          {{
            loading
              ? '读取中…'
              : query.trim()
                ? '没有匹配的连接器'
                : '还没有连接器，点「新增」写到 mcp 目录'
          }}
        </p>
      </div>

      <section v-if="pendingItems.length" class="mt-4">
        <h2 class="mb-2 text-sm font-medium">本机未同步</h2>
        <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
          <div class="divide-y divide-[var(--ec-border)]">
            <div
              v-for="item in pendingItems"
              :key="item.slug"
              class="flex items-start gap-3 px-3.5 py-2.5"
            >
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-baseline gap-1.5">
                  <span class="text-sm">{{ item.name || item.slug }}</span>
                  <span class="font-mono text-[11px] text-[var(--ec-fg-muted)]"
                    >{{ item.slug }}.json</span
                  >
                  <span
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                    >未同步</span
                  >
                </div>
                <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                  {{ item.config?.description || localTarget(item) }}
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  class="h-7 rounded-md px-2 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                  @click="editConnector(item)"
                >
                  编辑
                </button>
                <button
                  type="button"
                  class="grid h-7 w-7 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_8%,transparent)] hover:text-[var(--ec-danger)] disabled:opacity-40"
                  :disabled="busy !== ''"
                  title="删除本机配置"
                  aria-label="删除本机配置"
                  @click="removeLocal(item)"
                >
                  <TrashTaperedIcon class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>

    <ConnectorEditorDialog
      v-model:show="editorOpen"
      :slug="editorSlug"
      :create="editorCreate"
      @saved="onSaved"
    />
  </div>
</template>
