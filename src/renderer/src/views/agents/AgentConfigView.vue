<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from '@/components/ui/feedback'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import type { LoopPackage } from '@shared/loop'
import { DEFAULT_PREDEFINED_TOOLS } from '@shared/loop'
import type {
  AgentCapabilityState,
  BoundEntry,
  CapabilityConnectorItem,
  CapabilityLibrary,
  CapabilitySkillItem,
  CapabilityToolItem,
  CapabilityKind,
  ConnectorCatalog
} from '@shared/capability'
import PackageUiPanel from './components/PackageUiPanel.vue'
import { formatBytes, shortDate } from './capabilityUi'

/**
 * 智能体配置页：/agents/:id/config。
 * 左边四项——用户设置、工具、技能配置、连接器配置；勾选后自动保存，把能力从总目录
 * 复制进 agents/<id>/{tools,skills,connectors}，取消勾选就删副本。
 */

type Tab = 'settings' | 'tools' | 'skills' | 'connectors'

const route = useRoute()
const router = useRouter()
const message = useMessage()

const agentId = computed(() => String(route.params.id || ''))

const pkg = ref<LoopPackage | null>(null)
const library = ref<CapabilityLibrary | null>(null)
const state = ref<AgentCapabilityState | null>(null)
const loading = ref(true)
const errorText = ref('')
const tab = ref<Tab>('settings')
const saving = ref(false)
const structureOpen = ref(false)

const tools = ref<string[]>([])
const skills = ref<string[]>([])
const connectors = ref<Record<string, string[]>>({})
/** 内置工具的勾选结果；加载后默认等于这个智能体能用的内置工具。 */
const predefined = ref<string[]>([])

/** 这个智能体可用的内置工具：包清单没声明时用全局默认名单（与运行时一致）。 */
const builtinTools = computed(() => {
  const declared = pkg.value?.predefinedTools
  return declared ? [...declared] : [...DEFAULT_PREDEFINED_TOOLS]
})

const tabs: { key: Tab; label: string }[] = [
  { key: 'settings', label: '用户设置' },
  { key: 'tools', label: '工具' },
  { key: 'skills', label: '技能配置' },
  { key: 'connectors', label: '连接器配置' }
]

const boundMap = computed(() => {
  const map = new Map<string, BoundEntry['state']>()
  for (const item of state.value?.tools || []) map.set(`tools:${item.id}`, item.state)
  for (const item of state.value?.skills || []) map.set(`skills:${item.id}`, item.state)
  for (const item of state.value?.connectors || []) map.set(`connectors:${item.id}`, item.state)
  return map
})

const structureText = computed(() => {
  const id = agentId.value
  return [
    `${state.value?.dir || `~/.every-buddy/agents/${id}`}/`,
    '├─ capabilities.json   # 绑定清单（来源、哈希、复制时间）',
    '├─ tools/              # 从能力中心复制的工具副本',
    '├─ skills/             # 从能力中心复制的技能目录',
    '├─ connectors/         # 连接器 JSON 副本（含勾选的工具）',
    '└─ .backup/            # 覆盖前备份的旧副本',
    '',
    '~/.every-buddy/packages/<id>/<version>/   # 包本体，升级即替换',
    '~/.every-buddy/capabilities/              # 能力中心原件',
    '~/.every-buddy/env/<id>.json              # 用户设置保存的值'
  ].join('\n')
})

let saveTimer: ReturnType<typeof setTimeout> | null = null
let saveAgain = false

/** 勾选变化后自动落盘；300ms 防抖，避免连点多次复制。 */
function scheduleSave(): void {
  if (!pkg.value || loading.value) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void persist()
  }, 300)
}

async function persist(): Promise<void> {
  const current = pkg.value
  if (!current) return
  if (saving.value) {
    saveAgain = true
    return
  }
  saving.value = true
  try {
    await window.api?.capability?.save(
      agentId.value,
      {
        tools: [...tools.value],
        skills: [...skills.value],
        connectors: Object.entries(connectors.value).map(([id, names]) => ({ id, tools: names })),
        predefinedTools: [...predefined.value]
      },
      current.version
    )
    // 只刷新绑定状态，不重载整页：勾选结果就是刚保存的这一份。
    const st = await window.api?.capability?.state?.(agentId.value)
    if (st) state.value = st
  } catch (err) {
    message.error(err instanceof Error ? err.message : '自动保存失败')
    await load()
  } finally {
    saving.value = false
    if (saveAgain) {
      saveAgain = false
      void persist()
    }
  }
}

function togglePredefined(name: string): void {
  predefined.value = predefined.value.includes(name)
    ? predefined.value.filter((item) => item !== name)
    : [...predefined.value, name]
  scheduleSave()
}

function toggleTool(id: string): void {
  tools.value = tools.value.includes(id)
    ? tools.value.filter((item) => item !== id)
    : [...tools.value, id]
  scheduleSave()
}

function toggleSkill(id: string): void {
  skills.value = skills.value.includes(id)
    ? skills.value.filter((item) => item !== id)
    : [...skills.value, id]
  scheduleSave()
}

function toggleConnector(slug: string): void {
  if (connectors.value[slug]) {
    const next = { ...connectors.value }
    delete next[slug]
    connectors.value = next
    scheduleSave()
    return
  }
  const catalog = library.value?.catalogs?.[slug]
  connectors.value = { ...connectors.value, [slug]: catalog?.tools.map((tool) => tool.name) || [] }
  scheduleSave()
}

function toggleConnectorTool(slug: string, tool: string): void {
  const current = connectors.value[slug] || []
  connectors.value = {
    ...connectors.value,
    [slug]: current.includes(tool) ? current.filter((name) => name !== tool) : [...current, tool]
  }
  scheduleSave()
}

function badgeOf(
  kind: CapabilityKind,
  id: string
): { text: string; tone: 'ok' | 'warn' | 'danger' } | null {
  const value = boundMap.value.get(`${kind}:${id}`)
  if (value === 'changed') return { text: '可更新', tone: 'warn' }
  if (value === 'orphan') return { text: '原件已移除', tone: 'danger' }
  return null
}

function unavailable(kind: CapabilityKind, id: string): boolean {
  return boundMap.value.get(`${kind}:${id}`) === 'orphan'
}

async function load(): Promise<void> {
  loading.value = true
  errorText.value = ''
  try {
    const home = await window.api?.loop?.listAgentHome?.()
    const found = (home?.packages || []).find((item) => item.id === agentId.value)
    if (!found) throw new Error(`智能体未安装: ${agentId.value}`)
    pkg.value = found

    const api = window.api?.capability
    if (!api?.state || !api.library) throw new Error('能力中心只能在桌面端使用')
    const [lib, st] = await Promise.all([api.library(), api.state(agentId.value)])
    library.value = lib.library
    state.value = st
    tools.value = st.tools.filter((item) => item.state !== 'orphan').map((item) => item.id)
    skills.value = st.skills.filter((item) => item.state !== 'orphan').map((item) => item.id)
    const connectorSelection: Record<string, string[]> = {}
    for (const item of st.connectors) {
      if (item.state === 'orphan') continue
      connectorSelection[item.id] = [...(item.tools || [])]
    }
    connectors.value = connectorSelection
    predefined.value = st.predefinedTools ? [...st.predefinedTools] : [...builtinTools.value]
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取配置失败'
  } finally {
    loading.value = false
  }
}

async function openDir(): Promise<void> {
  try {
    await window.api?.capability?.openAgentDir(agentId.value)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打开目录失败')
  }
}

async function refreshConnectors(): Promise<void> {
  try {
    const result = await window.api?.capability?.library(true)
    if (result) library.value = result.library
    message.success('已重新连接')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '重连失败')
  }
}

function skillHint(item: CapabilitySkillItem): string {
  return `${item.fileCount} 个文件 · ${formatBytes(item.size)}`
}

function toolHint(item: CapabilityToolItem): string {
  return `${formatBytes(item.size)} · ${shortDate(item.modifiedAt)}`
}

function connectorTarget(item: CapabilityConnectorItem): string {
  return [item.transport, item.target].filter(Boolean).join(' · ')
}

function catalogOf(slug: string): ConnectorCatalog | null {
  return library.value?.catalogs?.[slug] || null
}

function catalogTools(slug: string): ConnectorCatalog['tools'] {
  return catalogOf(slug)?.tools || []
}

function connectorTools(slug: string): string[] {
  return connectors.value[slug] || []
}

/** 连接器配置的编辑弹窗，表单 / JSON 双模式。 */
const connectorEditorOpen = ref(false)
const connectorEditorSlug = ref('')

function openConnectorEditor(slug: string): void {
  connectorEditorSlug.value = slug
  connectorEditorOpen.value = true
}

/** 保存后：配置中心重新读一遍，已勾选的连接器再同步一次副本（把新配置带进智能体目录）。 */
async function onConnectorSaved(): Promise<void> {
  try {
    const result = await window.api?.capability?.library(true)
    if (result) library.value = result.library
    if (connectors.value[connectorEditorSlug.value]) scheduleSave()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '刷新连接器失败')
  }
}

function onPkgChanged(value: LoopPackage): void {
  pkg.value = value
}

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  // 还没到防抖时间就离开页面：把这次勾选立刻落盘。
  if (!saveTimer) return
  clearTimeout(saveTimer)
  saveTimer = null
  void persist()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-[var(--ec-canvas-subtle)] text-[var(--ec-fg)]">
    <header
      class="window-drag flex shrink-0 items-center gap-3 border-b border-[var(--ec-border)] px-4 py-2.5"
    >
      <button
        type="button"
        class="grid h-8 w-8 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
        aria-label="返回能力中心"
        @click="router.push('/agents')"
      >
        <svg viewBox="0 0 16 16" class="h-4 w-4" fill="none" aria-hidden="true">
          <path
            d="M9.6 3.2 4.8 8l4.8 4.8"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
          />
        </svg>
      </button>
      <UiAvatar v-if="pkg" :name="pkg.name" :image="pkg.avatar" :size="34" />
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-baseline gap-1.5">
          <h1 class="truncate text-sm font-semibold">{{ pkg?.name || agentId }}</h1>
          <span class="text-xs text-[var(--ec-fg-muted)]">{{ pkg?.version }}</span>
          <span
            v-if="pkg"
            class="rounded-full px-1.5 text-[11px]"
            :class="
              pkg.source === 'store'
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
                : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
            "
          >
            {{ pkg.source === 'store' ? '商店' : '本机导入' }}
          </span>
        </div>
        <p class="truncate font-mono text-[11px] text-[var(--ec-fg-muted)]">
          {{ state?.dir || `~/.every-buddy/agents/${agentId}` }}
          <span v-if="pkg" class="font-sans"> · 包 {{ pkg.version }}</span>
        </p>
      </div>
      <span v-if="saving" class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">保存中…</span>
      <button
        type="button"
        class="h-7 shrink-0 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        @click="structureOpen = true"
      >
        磁盘结构
      </button>
      <button
        type="button"
        class="h-7 shrink-0 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        @click="openDir"
      >
        打开目录
      </button>
    </header>

    <div class="flex min-h-0 flex-1">
      <nav
        class="ec-list flex w-[184px] shrink-0 flex-col gap-0.5 border-r border-[var(--ec-border)] px-2 py-3"
      >
        <button
          v-for="item in tabs"
          :key="item.key"
          type="button"
          class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm"
          :class="
            tab === item.key
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] font-medium text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
          "
          @click="tab = item.key"
        >
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
        </button>
      </nav>

      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <div class="flex min-h-0 flex-1 flex-col px-5 py-4">
          <p
            v-if="errorText"
            class="mb-3 shrink-0 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-sm text-[var(--ec-danger)]"
          >
            {{ errorText }}
          </p>

          <section v-show="tab === 'settings'" class="flex min-h-0 flex-1 flex-col">
            <p v-if="loading" class="text-xs text-[var(--ec-fg-muted)]">正在读取配置…</p>
            <div
              v-else-if="pkg?.hasUi"
              class="mx-auto flex min-h-0 w-full max-w-[1000px] flex-1 flex-col"
            >
              <PackageUiPanel
                class="min-h-0 flex-1"
                fill
                :pkg="pkg"
                :show-close="false"
                @changed="onPkgChanged"
              />
            </div>
            <p v-else class="text-xs text-[var(--ec-fg-muted)]">该智能体没有提供配置界面。</p>
          </section>

          <div v-if="tab !== 'settings'" class="min-h-0 flex-1 overflow-auto pr-1">
            <section v-if="tab === 'tools'" class="space-y-4">
              <div v-if="builtinTools.length">
                <h2 class="mb-2 text-sm font-medium">内置工具</h2>
                <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
                  <div class="divide-y divide-[var(--ec-border)]">
                    <label
                      v-for="name in builtinTools"
                      :key="name"
                      class="flex cursor-pointer items-center gap-3 px-3.5 py-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        class="h-4 w-4 shrink-0 accent-[var(--ec-accent)]"
                        :checked="predefined.includes(name)"
                        @change="togglePredefined(name)"
                      />
                      <span class="font-mono text-xs">{{ name }}</span>
                    </label>
                  </div>
                </div>
              </div>

              <div v-if="pkg?.tools.length">
                <h2 class="mb-2 text-sm font-medium">插件工具</h2>
                <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
                  <div class="divide-y divide-[var(--ec-border)]">
                    <div
                      v-for="tool in pkg.tools"
                      :key="tool.name"
                      class="flex items-start gap-3 px-3.5 py-2"
                    >
                      <span class="mt-0.5 w-4 shrink-0 text-[var(--ec-fg-muted)]">·</span>
                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-baseline gap-1.5">
                          <span class="font-mono text-xs">{{ tool.name }}</span>
                          <span
                            class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                            >来自包</span
                          >
                        </div>
                        <p class="mt-0.5 text-xs text-[var(--ec-fg-muted)]">
                          {{ tool.description }}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <div class="mb-2 flex items-baseline gap-2">
                  <h2 class="text-sm font-medium">我的工具</h2>
                  <span class="flex-1" />
                  <button
                    type="button"
                    class="text-[11px] text-[var(--ec-accent)]"
                    @click="router.push('/agents/library')"
                  >
                    去我的能力导入
                  </button>
                </div>
                <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
                  <div v-if="library?.tools.length" class="divide-y divide-[var(--ec-border)]">
                    <label
                      v-for="item in library.tools"
                      :key="item.id"
                      class="flex cursor-pointer items-start gap-3 px-3.5 py-2.5"
                      :class="{ 'opacity-50': unavailable('tools', item.id) }"
                    >
                      <input
                        type="checkbox"
                        class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--ec-accent)]"
                        :checked="tools.includes(item.id)"
                        :disabled="unavailable('tools', item.id)"
                        @change="toggleTool(item.id)"
                      />
                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-baseline gap-1.5">
                          <span class="text-sm">{{ item.name || item.id }}</span>
                          <span class="font-mono text-[11px] text-[var(--ec-fg-muted)]"
                            >{{ item.id }}.js</span
                          >
                          <span
                            v-if="badgeOf('tools', item.id)"
                            class="rounded-full px-1.5 text-[11px]"
                            :class="
                              badgeOf('tools', item.id)?.tone === 'danger'
                                ? 'bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] text-[var(--ec-danger)]'
                                : 'bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] text-[var(--ec-attention)]'
                            "
                          >
                            {{ badgeOf('tools', item.id)?.text }}
                          </span>
                        </div>
                        <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                          {{ item.error || item.description || '暂无简介' }}
                        </p>
                      </div>
                      <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{
                        toolHint(item)
                      }}</span>
                    </label>
                  </div>
                  <p v-else class="px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]">暂无工具</p>
                </div>
              </div>
            </section>

            <section v-else-if="tab === 'skills'" class="space-y-4">
              <div v-if="pkg?.skills.length">
                <h2 class="mb-2 text-sm font-medium">插件技能</h2>
                <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
                  <div class="divide-y divide-[var(--ec-border)]">
                    <div v-for="skill in pkg.skills" :key="skill.name" class="px-3.5 py-2">
                      <div class="flex flex-wrap items-baseline gap-1.5">
                        <span class="text-sm">{{ skill.name }}</span>
                        <span
                          class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                          >来自包</span
                        >
                      </div>
                      <p class="mt-0.5 text-xs text-[var(--ec-fg-muted)]">
                        {{ skill.description }}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <div class="mb-2 flex items-baseline gap-2">
                  <h2 class="text-sm font-medium">我的技能</h2>
                  <span class="flex-1" />
                  <button
                    type="button"
                    class="text-[11px] text-[var(--ec-accent)]"
                    @click="router.push('/agents/library')"
                  >
                    去我的能力导入
                  </button>
                </div>
                <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
                  <div v-if="library?.skills.length" class="divide-y divide-[var(--ec-border)]">
                    <label
                      v-for="item in library.skills"
                      :key="item.id"
                      class="flex cursor-pointer items-start gap-3 px-3.5 py-2.5"
                      :class="{ 'opacity-50': unavailable('skills', item.id) }"
                    >
                      <input
                        type="checkbox"
                        class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--ec-accent)]"
                        :checked="skills.includes(item.id)"
                        :disabled="unavailable('skills', item.id)"
                        @change="toggleSkill(item.id)"
                      />
                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-baseline gap-1.5">
                          <span class="text-sm">{{ item.name }}</span>
                          <span class="font-mono text-[11px] text-[var(--ec-fg-muted)]">{{
                            item.id
                          }}</span>
                          <span
                            v-if="badgeOf('skills', item.id)"
                            class="rounded-full px-1.5 text-[11px]"
                            :class="
                              badgeOf('skills', item.id)?.tone === 'danger'
                                ? 'bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] text-[var(--ec-danger)]'
                                : 'bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] text-[var(--ec-attention)]'
                            "
                          >
                            {{ badgeOf('skills', item.id)?.text }}
                          </span>
                        </div>
                        <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                          {{ item.error || item.description || '暂无简介' }}
                        </p>
                      </div>
                      <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">{{
                        skillHint(item)
                      }}</span>
                    </label>
                  </div>
                  <p v-else class="px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]">暂无技能</p>
                </div>
              </div>
            </section>

            <section v-if="tab === 'connectors'" class="space-y-4">
              <div class="flex items-baseline gap-2">
                <h2 class="text-sm font-medium">连接器（MCP）</h2>
                <span class="flex-1" />
                <button
                  type="button"
                  class="text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
                  @click="refreshConnectors"
                >
                  重新连接
                </button>
              </div>

              <div class="space-y-2">
                <div
                  v-for="item in library?.connectors || []"
                  :key="item.id"
                  class="rounded-xl border border-[var(--ec-border)] ec-skin-raised"
                >
                  <div class="flex items-start gap-3 px-3.5 py-2.5">
                    <input
                      type="checkbox"
                      class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--ec-accent)]"
                      :checked="!!connectors[item.id]"
                      :disabled="unavailable('connectors', item.id)"
                      @change="toggleConnector(item.id)"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-baseline gap-1.5">
                        <span class="text-sm">{{ item.name }}</span>
                        <span class="font-mono text-[11px] text-[var(--ec-fg-muted)]"
                          >{{ item.id }}.json</span
                        >
                        <span
                          class="rounded-full px-1.5 text-[11px]"
                          :class="
                            catalogOf(item.id)?.status === 'connected'
                              ? 'bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] text-[var(--ec-success)]'
                              : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
                          "
                        >
                          {{ catalogOf(item.id)?.status === 'connected' ? '已连接' : '未连接' }}
                        </span>
                        <span
                          v-if="item.hasSecret"
                          class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                        >
                          含密钥
                        </span>
                        <span
                          v-if="badgeOf('connectors', item.id)"
                          class="rounded-full px-1.5 text-[11px]"
                          :class="
                            badgeOf('connectors', item.id)?.tone === 'danger'
                              ? 'bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] text-[var(--ec-danger)]'
                              : 'bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] text-[var(--ec-attention)]'
                          "
                        >
                          {{ badgeOf('connectors', item.id)?.text }}
                        </span>
                      </div>
                      <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                        {{ item.error || item.description || connectorTarget(item) }}
                      </p>
                    </div>
                    <div class="flex shrink-0 flex-col items-end gap-1">
                      <button
                        type="button"
                        class="rounded-md px-2 py-0.5 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                        @click="openConnectorEditor(item.id)"
                      >
                        编辑
                      </button>
                      <span class="text-[11px] text-[var(--ec-fg-muted)]">
                        {{
                          connectors[item.id]
                            ? connectorTools(item.id).length
                              ? `${connectorTools(item.id).length} 个工具`
                              : '全部工具'
                            : ''
                        }}
                      </span>
                    </div>
                  </div>

                  <div
                    v-if="connectors[item.id]"
                    class="border-t border-[var(--ec-border)] px-3.5 py-2 pl-10"
                  >
                    <template v-if="catalogTools(item.id).length">
                      <label
                        v-for="tool in catalogTools(item.id)"
                        :key="tool.name"
                        class="flex cursor-pointer items-start gap-2 py-1"
                      >
                        <input
                          type="checkbox"
                          class="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--ec-accent)]"
                          :checked="connectorTools(item.id).includes(tool.name)"
                          @change="toggleConnectorTool(item.id, tool.name)"
                        />
                        <span class="font-mono text-[11px]">{{ tool.name }}</span>
                        <span
                          class="min-w-0 flex-1 truncate text-[11px] text-[var(--ec-fg-muted)]"
                          >{{ tool.description }}</span
                        >
                      </label>
                    </template>
                    <p v-else class="py-1 text-[11px] text-[var(--ec-fg-muted)]">
                      还没有连上这个 Server（{{
                        catalogOf(item.id)?.error || '未连接'
                      }}），先「重新连接」再选工具。
                    </p>
                  </div>
                </div>
                <p
                  v-if="!library?.connectors.length"
                  class="rounded-xl border border-[var(--ec-border)] px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]"
                >
                  暂无连接器
                </p>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>

    <ConnectorEditorDialog
      v-model:show="connectorEditorOpen"
      :slug="connectorEditorSlug"
      @saved="onConnectorSaved"
    />

    <UiDialog v-model:show="structureOpen" title="磁盘结构" width="640px">
      <pre
        class="whitespace-pre-wrap break-words rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-inset)] p-3 font-mono text-[11px] leading-6 text-[var(--ec-fg-muted)]"
        >{{ structureText }}</pre>
    </UiDialog>
  </div>
</template>
