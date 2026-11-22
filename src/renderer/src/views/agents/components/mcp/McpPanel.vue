<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import {
  createMcpServer,
  deleteMcpServer,
  listMcpBindings,
  listMcpServers,
  listMcpTools,
  saveMcpBindings,
  setMcpToolEnabled,
  updateMcpServer,
  type McpServer,
  type McpServerBody,
  type McpTool,
  type McpTransport
} from '@/api/mcp'
import { listAgents, type AgentItem } from '@/api/catalog'
import { syncMcpAll } from '@/lib/mcpSync'
import {
  applyConfigJson,
  emptyMcpForm,
  formToConfigJson,
  linesOf,
  linesToMap,
  mapToLines,
  type McpFormState
} from '@/lib/mcpConfigJson'

/**
 * MCP 服务：用户注册的 MCP Server 统一在这里管理，与工具库分开。
 * 定义存服务端；连接、tools/list 与执行都在本机客户端。
 * 「同步」= 本机重连所有启用的 Server 并把工具目录回传服务端。
 */

const props = defineProps<{
  loggedIn: boolean
}>()

const emit = defineEmits<{
  count: [value: number]
}>()

const message = useMessage()
const dialog = useDialog()

const loading = ref(false)
const failed = ref(false)
const syncing = ref(false)
const servers = ref<McpServer[]>([])
const keyword = ref('')

const expandedId = ref(0)
const toolsByServer = ref<Record<number, McpTool[]>>({})
const toolsLoading = ref(false)

// ---------- 新建 / 编辑 ----------

const formOpen = ref(false)
const saving = ref(false)
const editing = ref<McpServer | null>(null)
const form = ref<McpFormState>({ ...emptyMcpForm })

const TRANSPORT_OPTIONS = [
  { label: 'stdio（本机命令）', value: 'stdio' },
  { label: 'HTTP（Streamable，现行规范）', value: 'http' },
  { label: 'SSE（旧版 HTTP+SSE）', value: 'sse' }
]

// ---------- 表单 / JSON 双模式 ----------

type EditorMode = 'form' | 'json'
/** 默认表单；JSON 模式编辑的是与 REST 接口同构的一份配置。 */
const editorMode = ref<EditorMode>('form')
const jsonText = ref('')
const jsonError = ref('')

/** 切换前互相同步：JSON 有错就留在 JSON，不丢用户输入。 */
function switchMode(next: EditorMode): void {
  if (next === editorMode.value) return
  jsonError.value = ''
  if (next === 'json') {
    jsonText.value = JSON.stringify(formToConfigJson(form.value), null, 2)
    editorMode.value = 'json'
    return
  }
  try {
    // 切换用宽松解析：新建未填写时也允许自由往返，必填校验留给保存。
    form.value = applyConfigJson(jsonText.value, false)
    editorMode.value = 'form'
  } catch (err) {
    jsonError.value = err instanceof Error ? err.message : String(err)
  }
}

// ---------- 绑定智能体 ----------

const bindOpen = ref(false)
const bindSaving = ref(false)
const bindServer = ref<McpServer | null>(null)
const agents = ref<AgentItem[]>([])
const bindAgentId = ref<number | null>(null)
const bindAll = ref(true)
const bindSelected = ref<Set<string>>(new Set())
const bindTools = ref<McpTool[]>([])

const AGENT_PLACEHOLDER = '选择智能体'

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return servers.value
  return servers.value.filter((item) =>
    [item.name, item.slug, item.description, item.command, item.url]
      .join('\n')
      .toLowerCase()
      .includes(kw)
  )
})

const agentOptions = computed(() => [
  { label: AGENT_PLACEHOLDER, value: 0 },
  ...agents.value
    .filter((item) => !item.isGlobal)
    .map((item) => ({ label: item.name || item.agentId, value: item.id }))
])

const STATUS_LABELS: Record<string, string> = {
  connected: '已连接',
  error: '连接失败',
  unknown: '未同步'
}

function statusClass(status: string): string {
  if (status === 'connected') return 'text-[var(--ec-success,#0a7a56)]'
  if (status === 'error') return 'text-[var(--ec-danger)]'
  return 'text-[var(--ec-fg-muted)]'
}

async function load(): Promise<void> {
  if (!props.loggedIn) {
    servers.value = []
    emit('count', 0)
    return
  }
  loading.value = true
  failed.value = false
  try {
    servers.value = await listMcpServers()
    emit('count', servers.value.length)
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

async function onSync(): Promise<void> {
  if (syncing.value) return
  syncing.value = true
  try {
    await syncMcpAll(true)
    await load()
    if (expandedId.value) await loadTools(expandedId.value)
    message.success('已同步本机 MCP 连接与工具目录')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '同步失败')
  } finally {
    syncing.value = false
  }
}

async function loadTools(serverId: number): Promise<void> {
  toolsLoading.value = true
  try {
    toolsByServer.value = {
      ...toolsByServer.value,
      [serverId]: await listMcpTools(serverId)
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '读取工具目录失败')
  } finally {
    toolsLoading.value = false
  }
}

async function toggleExpand(server: McpServer): Promise<void> {
  if (expandedId.value === server.id) {
    expandedId.value = 0
    return
  }
  expandedId.value = server.id
  if (!toolsByServer.value[server.id]) await loadTools(server.id)
}

function transportOf(raw: string): McpTransport {
  if (raw === 'http') return 'http'
  if (raw === 'sse') return 'sse'
  return 'stdio'
}

function bodyOf(server: McpServer, enabled: boolean): McpServerBody {
  return {
    name: server.name,
    description: server.description,
    transport: transportOf(server.transport),
    command: server.command,
    args: server.args,
    env: server.env,
    url: server.url,
    headers: server.headers,
    enabled
  }
}

async function toggleServer(server: McpServer, enabled: boolean): Promise<void> {
  try {
    await updateMcpServer(server.id, bodyOf(server, enabled))
    await syncMcpAll()
    await load()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新失败')
    await load()
  }
}

async function toggleTool(tool: McpTool, enabled: boolean): Promise<void> {
  try {
    await setMcpToolEnabled(tool.id, enabled)
    tool.enabled = enabled
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新工具失败')
  }
}

function resetEditor(): void {
  editorMode.value = 'form'
  jsonText.value = ''
  jsonError.value = ''
}

function openCreate(): void {
  editing.value = null
  resetEditor()
  form.value = { ...emptyMcpForm }
  formOpen.value = true
}

function openEdit(server: McpServer): void {
  editing.value = server
  resetEditor()
  form.value = {
    name: server.name,
    description: server.description,
    transport: transportOf(server.transport),
    command: server.command,
    argsText: server.args.join('\n'),
    envText: mapToLines(server.env),
    url: server.url,
    headersText: mapToLines(server.headers),
    enabled: server.enabled
  }
  formOpen.value = true
}

async function saveForm(): Promise<void> {
  // JSON 模式先解析回表单字段，不合法就停在 JSON 里改。
  if (editorMode.value === 'json') {
    try {
      form.value = applyConfigJson(jsonText.value)
      jsonError.value = ''
    } catch (err) {
      jsonError.value = err instanceof Error ? err.message : String(err)
      return
    }
  }
  const name = form.value.name.trim()
  if (!name) {
    message.warning('请填写名称')
    return
  }
  if (form.value.transport === 'stdio' && !form.value.command.trim()) {
    message.warning('stdio 方式需要填写启动命令')
    return
  }
  if (form.value.transport !== 'stdio' && !form.value.url.trim()) {
    message.warning('HTTP / SSE 方式需要填写服务地址')
    return
  }
  const body: McpServerBody = {
    name,
    description: form.value.description.trim(),
    transport: (form.value.transport === 'http'
      ? 'http'
      : form.value.transport === 'sse'
        ? 'sse'
        : 'stdio') as McpTransport,
    command: form.value.command.trim(),
    args: linesOf(form.value.argsText),
    env: linesToMap(form.value.envText),
    url: form.value.url.trim(),
    headers: linesToMap(form.value.headersText),
    enabled: form.value.enabled
  }
  saving.value = true
  try {
    if (editing.value) {
      await updateMcpServer(editing.value.id, body)
    } else {
      await createMcpServer(body)
    }
    formOpen.value = false
    message.success('已保存，正在同步本机连接')
    // 保存后立即连接并回传目录，状态与工具数随即刷新。
    void syncMcpAll(true)
      .then(load)
      .catch(() => {})
    await load()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    saving.value = false
  }
}

function removeServer(server: McpServer): void {
  dialog.warning({
    title: '删除确认',
    content: `确定删除 MCP 服务「${server.name}」？其工具目录与智能体绑定会一并删除。`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      try {
        await deleteMcpServer(server.id)
        message.success('已删除')
        if (expandedId.value === server.id) expandedId.value = 0
        void syncMcpAll().catch(() => {})
        await load()
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除失败')
      }
    }
  })
}

async function openBind(server: McpServer): Promise<void> {
  bindServer.value = server
  bindAgentId.value = null
  bindAll.value = true
  bindSelected.value = new Set()
  bindOpen.value = true
  try {
    bindTools.value = toolsByServer.value[server.id] || (await listMcpTools(server.id))
    agents.value = await listAgents()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '读取智能体失败')
  }
}

watch(bindAgentId, async (agentId) => {
  bindAll.value = true
  bindSelected.value = new Set()
  if (!agentId || !bindServer.value) return
  try {
    const bindings = await listMcpBindings(agentId)
    const hit = bindings.find((item) => item.serverId === bindServer.value?.id)
    if (!hit) return
    if (hit.toolNames.includes('')) {
      bindAll.value = true
    } else {
      bindAll.value = false
      bindSelected.value = new Set(hit.toolNames)
    }
  } catch {
    // 读不到旧绑定就按未绑定展示。
  }
})

function toggleBindTool(name: string): void {
  const next = new Set(bindSelected.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  bindSelected.value = next
}

async function saveBind(): Promise<void> {
  if (!bindServer.value || !bindAgentId.value) {
    message.warning('请选择智能体')
    return
  }
  const toolNames = bindAll.value ? [''] : [...bindSelected.value]
  bindSaving.value = true
  try {
    await saveMcpBindings(bindAgentId.value, bindServer.value.id, toolNames)
    message.success(toolNames.length ? '绑定已保存' : '已解除绑定')
    bindOpen.value = false
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存绑定失败')
  } finally {
    bindSaving.value = false
  }
}

watch(
  () => props.loggedIn,
  () => void load()
)

onMounted(() => void load())
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div
      class="window-drag flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <p class="min-w-0 flex-1 truncate text-sm font-medium">MCP 服务</p>
      <input
        v-model="keyword"
        type="search"
        placeholder="搜索 MCP 服务"
        aria-label="搜索 MCP 服务"
        class="h-7 w-48 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
      <UiButton size="small" :disabled="!loggedIn || syncing" @click="onSync">
        {{ syncing ? '同步中…' : '同步' }}
      </UiButton>
      <UiButton size="small" type="primary" :disabled="!loggedIn" @click="openCreate"
        >注册</UiButton
      >
    </div>

    <p
      v-if="!loggedIn"
      class="mx-5 mt-4 rounded-md border border-[var(--ec-border)] px-3 py-3 text-sm text-[var(--ec-fg-muted)]"
    >
      登录后可注册自己的 MCP Server。连接与执行都在本机客户端，工具目录由本机回传服务端。
    </p>
    <p
      v-else-if="failed"
      class="mx-5 mt-4 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-sm text-[var(--ec-danger)]"
    >
      读取 MCP 服务失败，请检查服务连接后重试。
    </p>

    <div v-else class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <p v-if="loading" class="text-sm text-[var(--ec-fg-muted)]">加载中…</p>
      <p
        v-else-if="!filtered.length"
        class="rounded-md border border-dashed border-[var(--ec-border)] px-4 py-6 text-center text-sm text-[var(--ec-fg-muted)]"
      >
        {{ servers.length ? '没有匹配的 MCP 服务' : '还没有注册 MCP 服务，点右上角「注册」添加。' }}
      </p>

      <div v-else class="flex flex-col gap-3">
        <article
          v-for="server in filtered"
          :key="server.id"
          class="rounded-xl border border-[var(--ec-border)] px-4 py-3"
        >
          <div class="flex items-center gap-3">
            <button
              type="button"
              class="min-w-0 flex-1 text-left"
              :aria-expanded="expandedId === server.id"
              @click="toggleExpand(server)"
            >
              <p class="flex items-center gap-2 text-sm font-medium">
                <span class="truncate">{{ server.name }}</span>
                <span class="shrink-0 text-[11px]" :class="statusClass(server.status)">
                  {{ STATUS_LABELS[server.status] || server.status }}
                </span>
              </p>
              <p class="mt-0.5 truncate text-xs text-[var(--ec-fg-muted)]">
                {{ server.transport === 'stdio' ? server.command : server.url }}
                <span v-if="server.toolCount"> · {{ server.toolCount }} 个工具</span>
                <span v-if="server.lastSyncedAt"> · 同步于 {{ server.lastSyncedAt }}</span>
              </p>
            </button>
            <UiSwitch
              size="small"
              :value="server.enabled"
              :aria-label="`启用 ${server.name}`"
              @update:value="toggleServer(server, $event)"
            />
            <UiButton size="small" @click="openBind(server)">绑定</UiButton>
            <UiButton size="small" @click="openEdit(server)">编辑</UiButton>
            <UiButton size="small" @click="removeServer(server)">删除</UiButton>
          </div>

          <p
            v-if="server.status === 'error' && server.lastError"
            class="mt-2 rounded-md bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)] px-2 py-1 text-xs text-[var(--ec-danger)]"
          >
            {{ server.lastError }}
          </p>

          <div v-if="expandedId === server.id" class="mt-3 border-t border-[var(--ec-border)] pt-3">
            <p v-if="toolsLoading" class="text-xs text-[var(--ec-fg-muted)]">读取工具目录…</p>
            <p
              v-else-if="!(toolsByServer[server.id] || []).length"
              class="text-xs text-[var(--ec-fg-muted)]"
            >
              还没有工具目录。启用后点「同步」，由本机连接该 Server 拉取 tools/list。
            </p>
            <ul v-else class="flex flex-col gap-1.5">
              <li
                v-for="tool in toolsByServer[server.id]"
                :key="tool.id"
                class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-[color-mix(in_srgb,var(--ec-fg)_5%,transparent)]"
              >
                <div class="min-w-0 flex-1">
                  <p class="truncate text-xs font-medium">{{ tool.name }}</p>
                  <p class="truncate text-[11px] text-[var(--ec-fg-muted)]">
                    {{ tool.description || tool.modelName }}
                  </p>
                </div>
                <code class="shrink-0 text-[10px] text-[var(--ec-fg-muted)]">{{
                  tool.modelName
                }}</code>
                <UiSwitch
                  size="small"
                  :value="tool.enabled"
                  :aria-label="`启用工具 ${tool.name}`"
                  @update:value="toggleTool(tool, $event)"
                />
              </li>
            </ul>
          </div>
        </article>
      </div>
    </div>

    <!-- 注册 / 编辑 -->
    <UiDialog
      :show="formOpen"
      :title="editing ? '编辑 MCP 服务' : '注册 MCP 服务'"
      :width="editorMode === 'json' ? '680px' : '560px'"
      @update:show="formOpen = $event"
    >
      <div class="flex flex-col gap-3">
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="rounded-md px-2.5 py-1 text-xs"
            :class="
              editorMode === 'form'
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
                : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
            "
            :aria-pressed="editorMode === 'form'"
            @click="switchMode('form')"
          >
            表单
          </button>
          <button
            type="button"
            class="rounded-md px-2.5 py-1 text-xs"
            :class="
              editorMode === 'json'
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
                : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
            "
            :aria-pressed="editorMode === 'json'"
            @click="switchMode('json')"
          >
            JSON
          </button>
        </div>
        <template v-if="editorMode === 'form'">
          <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
            名称
            <UiField v-model="form.name" placeholder="例如 文件系统" />
          </label>
          <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
            连接方式
            <UiSelect v-model="form.transport" :options="TRANSPORT_OPTIONS" />
          </label>
          <template v-if="form.transport === 'stdio'">
            <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
              启动命令（建议绝对路径，GUI 环境 PATH 与终端不同）
              <UiField v-model="form.command" placeholder="例如 /usr/local/bin/npx" />
            </label>
            <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
              参数（每行一个）
              <UiTextarea
                v-model="form.argsText"
                :rows="3"
                placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;/Users/me/docs"
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
              环境变量（每行 KEY=VALUE）
              <UiTextarea v-model="form.envText" :rows="2" placeholder="API_KEY=xxx" />
            </label>
          </template>
          <template v-else>
            <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
              服务地址（{{ form.transport === 'sse' ? 'SSE 端点 /sse' : 'Streamable HTTP' }}）
              <UiField v-model="form.url" placeholder="https://example.com/mcp" />
            </label>
            <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
              请求头（每行 KEY=VALUE）
              <UiTextarea
                v-model="form.headersText"
                :rows="2"
                placeholder="Authorization=Bearer xxx"
              />
            </label>
          </template>
          <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
            描述
            <UiField v-model="form.description" placeholder="给智能体看的用途说明" />
          </label>
          <label class="flex items-center gap-2 text-xs text-[var(--ec-fg-muted)]">
            <UiSwitch v-model:value="form.enabled" size="small" />
            启用（保存后本机立即连接并回传工具目录）
          </label>
        </template>
        <template v-else>
          <p class="text-[11px] leading-4 text-[var(--ec-fg-muted)]">
            直接编辑完整配置，字段与接口一致：name、transport、command/args/env、url/headers、
            enabled。切回表单会先用它覆盖表单值。
          </p>
          <UiTextarea
            v-model="jsonText"
            :rows="18"
            spellcheck="false"
            class="font-mono text-xs"
            placeholder='{&#10;  "name": "文件系统",&#10;  "transport": "stdio",&#10;  "command": "/usr/local/bin/npx",&#10;  "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/docs"],&#10;  "enabled": true&#10;}'
          />
          <p v-if="jsonError" class="text-xs leading-5 text-[var(--ec-danger)]">
            {{ jsonError }}
          </p>
        </template>
      </div>
      <template #footer>
        <UiButton size="small" @click="formOpen = false">取消</UiButton>
        <UiButton size="small" type="primary" :disabled="saving" @click="saveForm">
          {{ saving ? '保存中…' : '保存' }}
        </UiButton>
      </template>
    </UiDialog>

    <!-- 绑定智能体 -->
    <UiDialog
      :show="bindOpen"
      :title="`绑定智能体 · ${bindServer?.name || ''}`"
      width="480px"
      @update:show="bindOpen = $event"
    >
      <div class="flex flex-col gap-3">
        <label class="flex flex-col gap-1 text-xs text-[var(--ec-fg-muted)]">
          智能体（全局智能体不可绑定）
          <UiSelect v-model="bindAgentId" :options="agentOptions" />
        </label>
        <label class="flex items-center gap-2 text-xs text-[var(--ec-fg-muted)]">
          <UiSwitch v-model:value="bindAll" size="small" :disabled="!bindAgentId" />
          绑定全部工具（含以后新增的）
        </label>
        <div v-if="!bindAll && bindAgentId" class="max-h-56 overflow-auto">
          <p v-if="!bindTools.length" class="text-xs text-[var(--ec-fg-muted)]">
            该 Server 还没有工具目录，先同步。
          </p>
          <label
            v-for="tool in bindTools"
            :key="tool.id"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_5%,transparent)]"
          >
            <input
              type="checkbox"
              :checked="bindSelected.has(tool.name)"
              @change="toggleBindTool(tool.name)"
            />
            <span class="min-w-0 flex-1 truncate">{{ tool.name }}</span>
            <span class="truncate text-[10px] text-[var(--ec-fg-muted)]">{{
              tool.description
            }}</span>
          </label>
        </div>
        <p class="text-[11px] leading-4 text-[var(--ec-fg-muted)]">
          只有该智能体在这台客户端上执行时才会挂载这些工具；不选任何工具并保存即解除绑定。
        </p>
      </div>
      <template #footer>
        <UiButton size="small" @click="bindOpen = false">取消</UiButton>
        <UiButton
          size="small"
          type="primary"
          :disabled="bindSaving || !bindAgentId"
          @click="saveBind"
        >
          {{ bindSaving ? '保存中…' : '保存绑定' }}
        </UiButton>
      </template>
    </UiDialog>
  </div>
</template>
