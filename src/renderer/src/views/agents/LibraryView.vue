<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import type {
  CapabilityConnectorItem,
  CapabilityKind,
  CapabilityLibrary,
  CapabilitySkillItem,
  CapabilityToolItem,
  CapabilityUsage
} from '@shared/capability'
import { formatBytes, shortDate } from './capabilityUi'
import ExternalSkillPicker from './components/ExternalSkillPicker.vue'
import ConnectorEditorDialog from './components/capability/ConnectorEditorDialog.vue'

/**
 * 我的能力：能力中心总目录。这里只管原件——导入、打开位置、移除。
 * 智能体用的是它自己的副本，所以移除原件不会影响已绑定的智能体。
 */

type Group = CapabilityKind

const filters: { key: Group; label: string }[] = [
  { key: 'tools', label: '工具' },
  { key: 'skills', label: '技能' },
  { key: 'connectors', label: '连接器' }
]

const kindLabel: Record<Group, string> = {
  tools: '工具',
  skills: '技能',
  connectors: '连接器'
}

const message = useMessage()
const dialog = useDialog()

const library = ref<CapabilityLibrary | null>(null)
const usage = ref<CapabilityUsage[]>([])
const loading = ref(true)
const errorText = ref('')
const group = ref<Group>('tools')
const query = ref('')
const busy = ref('')
/** 「导入技能」下拉：本机 Claude Code / OpenCode、本地目录、zip 包。 */
const skillMenuOpen = ref(false)
const externalSource = ref<'claude' | 'opencode' | ''>('')
const connectorEditorOpen = ref(false)
const connectorEditorSlug = ref('')
const connectorEditorCreate = ref(false)

const usageOf = computed(() => {
  const map = new Map<string, string[]>()
  for (const item of usage.value) map.set(`${item.kind}:${item.id}`, item.agents)
  return map
})

const counts = computed(() => ({
  tools: library.value?.tools.length || 0,
  skills: library.value?.skills.length || 0,
  connectors: library.value?.connectors.length || 0
}))

const groups = computed(() => {
  const lib = library.value
  if (!lib) return []
  const text = query.value.trim().toLowerCase()
  const hit = (name: string, id: string, description: string): boolean => {
    if (!text) return true
    return `${name} ${id} ${description}`.toLowerCase().includes(text)
  }
  return [
    {
      kind: 'tools' as CapabilityKind,
      title: '工具',
      items: lib.tools.filter((item) => hit(item.name, item.id, item.description))
    },
    {
      kind: 'skills' as CapabilityKind,
      title: '技能',
      items: lib.skills.filter((item) => hit(item.name, item.id, item.description))
    },
    {
      kind: 'connectors' as CapabilityKind,
      title: '连接器',
      items: lib.connectors.filter((item) => hit(item.name, item.id, item.description))
    }
  ].filter((item) => group.value === item.kind)
})

function agentsFor(kind: CapabilityKind, id: string): string[] {
  return usageOf.value.get(`${kind}:${id}`) || []
}

function itemName(
  item: CapabilityToolItem | CapabilitySkillItem | CapabilityConnectorItem
): string {
  return item.name || item.id
}

function itemId(
  kind: CapabilityKind,
  item: CapabilityToolItem | CapabilitySkillItem | CapabilityConnectorItem
): string {
  return kind === 'tools' ? `${item.id}.js` : kind === 'skills' ? item.id : `${item.id}.json`
}

function itemMeta(
  kind: CapabilityKind,
  item: CapabilityToolItem | CapabilitySkillItem | CapabilityConnectorItem
): string {
  if (kind === 'skills') {
    const skill = item as CapabilitySkillItem
    return `${skill.fileCount} 个文件 · ${formatBytes(skill.size)}`
  }
  return `${formatBytes(item.size)} · 修改于 ${shortDate(item.modifiedAt)}`
}

function connectorLine(item: CapabilityConnectorItem): string {
  return [item.transport, item.target].filter(Boolean).join(' · ')
}

async function load(): Promise<void> {
  loading.value = true
  errorText.value = ''
  const api = window.api?.capability
  if (!api?.library) {
    errorText.value = '能力中心只能在桌面端使用'
    loading.value = false
    return
  }
  try {
    const result = await api.library()
    library.value = result.library
    usage.value = result.usage
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取能力中心失败'
  } finally {
    loading.value = false
  }
}

async function importItem(kind: CapabilityKind, zip = false): Promise<void> {
  const api = window.api?.capability
  if (!api || busy.value) return
  busy.value = kind
  try {
    if (kind === 'tools') await api.importTool()
    else if (kind === 'skills') {
      if (zip) await api.importSkillZip()
      else await api.importSkillDir()
    } else {
      await api.importConnector()
    }
    await load()
    message.success('已导入能力中心总目录，其他智能体可以直接勾选')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '导入失败')
  } finally {
    busy.value = ''
  }
}

function remove(
  kind: CapabilityKind,
  item: CapabilityToolItem | CapabilitySkillItem | CapabilityConnectorItem
): void {
  const label = kind === 'tools' ? '工具' : kind === 'skills' ? '技能' : '连接器'
  const name = itemName(item)
  const used = agentsFor(kind, item.id)
  dialog.warning({
    title: `移除${label}`,
    content: used.length
      ? `从能力中心移除「${name}」？已复制到 ${used.join('、')} 的副本不受影响、仍可用，但之后不能再绑定到新智能体。`
      : `从能力中心移除「${name}」？之后不能再绑定到任何智能体。`,
    positiveText: '移除',
    danger: true,
    onPositiveClick: async () => {
      busy.value = kind
      try {
        await window.api?.capability?.remove(kind, item.id)
        await load()
        message.success(`已移除${label}「${name}」`)
      } catch (err) {
        message.error(err instanceof Error ? err.message : '移除失败')
      } finally {
        busy.value = ''
      }
    }
  })
}

function openConnectorEditor(slug: string): void {
  connectorEditorCreate.value = false
  connectorEditorSlug.value = slug
  connectorEditorOpen.value = true
}

function createConnector(): void {
  connectorEditorCreate.value = true
  connectorEditorSlug.value = ''
  connectorEditorOpen.value = true
}

function onConnectorSaved(): void {
  void load()
}

async function openDir(kind: CapabilityKind): Promise<void> {  try {
    await window.api?.capability?.openCapabilityDir(kind)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打开目录失败')
  }
}

function openExternal(source: 'claude' | 'opencode'): void {
  skillMenuOpen.value = false
  externalSource.value = source
}

function pickNative(zip: boolean): void {
  skillMenuOpen.value = false
  void importItem('skills', zip)
}

function closeSkillMenu(event: MouseEvent): void {
  if (!skillMenuOpen.value) return
  const target = event.target
  if (target instanceof Element && target.closest('[data-skill-menu]')) return
  skillMenuOpen.value = false
}

onMounted(() => {
  void load()
  window.addEventListener('click', closeSkillMenu)
})

onBeforeUnmount(() => {
  window.removeEventListener('click', closeSkillMenu)
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      class="window-drag flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">我的能力</p>
        <p class="truncate text-[11px] text-[var(--ec-fg-muted)]">
          能力中心总目录 · 原件只存在本机
        </p>
      </div>
      <input
        v-model="query"
        type="search"
        placeholder="搜索名称或文件"
        aria-label="搜索能力"
        class="h-7 w-44 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <div class="flex flex-wrap items-center gap-1.5 pb-3">
        <button
          v-for="option in filters"
          :key="option.key"
          type="button"
          class="h-7 rounded-full border px-2.5 text-xs"
          :class="
            group === option.key
              ? 'border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
              : 'border-[var(--ec-border)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          @click="group = option.key"
        >
          {{ option.label }} {{ counts[option.key] }}
        </button>
      </div>

      <p
        v-if="errorText"
        class="mb-3 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger)]"
      >
        {{ errorText }}
      </p>

      <div v-for="block in groups" :key="block.kind" class="mb-4">
        <div class="flex flex-wrap items-center gap-2 pb-1.5">
          <h3 class="text-sm font-medium">{{ block.title }}</h3>
          <span class="flex-1" />
          <button
            v-if="block.kind === 'tools'"
            type="button"
            class="h-7 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-50"
            :disabled="busy === 'tools'"
            @click="importItem('tools')"
          >
            导入工具
          </button>
          <template v-else-if="block.kind === 'skills'">
            <div class="relative" data-skill-menu>
              <button
                type="button"
                class="h-7 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-50"
                :disabled="busy === 'skills'"
                @click.stop="skillMenuOpen = !skillMenuOpen"
              >
                导入技能
              </button>
              <div
                v-if="skillMenuOpen"
                class="absolute top-full right-0 z-20 mt-1 w-44 overflow-hidden rounded-md border border-[var(--ec-border)] bg-[var(--bg-elevated)] py-1 shadow-lg"
              >
                <button
                  type="button"
                  class="flex w-full px-3 py-1.5 text-left text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
                  @click="openExternal('claude')"
                >
                  从 Claude Code 导入
                </button>
                <button
                  type="button"
                  class="flex w-full px-3 py-1.5 text-left text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
                  @click="openExternal('opencode')"
                >
                  从 OpenCode 导入
                </button>
                <div class="my-1 border-t border-[var(--ec-border)]" />
                <button
                  type="button"
                  class="flex w-full px-3 py-1.5 text-left text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
                  @click="pickNative(false)"
                >
                  选择本地文件夹
                </button>
                <button
                  type="button"
                  class="flex w-full px-3 py-1.5 text-left text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
                  @click="pickNative(true)"
                >
                  导入 zip 技能包
                </button>
              </div>
            </div>
          </template>
          <button
            v-else
            type="button"
            class="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
            @click="createConnector"
          >
            新增连接器
          </button>
        </div>

        <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
          <div
            v-for="item in block.items"
            :key="item.id"
            class="flex items-start gap-3 border-b border-[var(--ec-border)] px-3.5 py-2.5 last:border-b-0"
          >
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-baseline gap-1.5">
                <span class="truncate text-sm">{{ itemName(item) }}</span>
                <span class="font-mono text-[11px] text-[var(--ec-fg-muted)]">
                  {{ itemId(block.kind, item) }}
                </span>
                <span
                  v-if="!agentsFor(block.kind, item.id).length"
                  class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                >
                  未使用
                </span>
                <span
                  v-if="item.error"
                  class="rounded-full bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-danger)]"
                  :title="item.error"
                >
                  有错误
                </span>
                <template v-if="block.kind === 'connectors'">
                  <span
                    v-if="(item as CapabilityConnectorItem).hasSecret"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                  >
                    含密钥
                  </span>
                  <span
                    class="rounded-full px-1.5 text-[11px]"
                    :class="
                      (item as CapabilityConnectorItem).enabled
                        ? 'bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] text-[var(--ec-success)]'
                        : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
                    "
                  >
                    {{ (item as CapabilityConnectorItem).enabled ? '已启用' : '未启用' }}
                  </span>
                </template>
              </div>
              <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                {{
                  item.description ||
                  (block.kind === 'connectors'
                    ? connectorLine(item as CapabilityConnectorItem)
                    : '暂无简介')
                }}
              </p>
              <div
                class="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ec-fg-muted)]"
              >
                <span>{{ itemMeta(block.kind, item) }}</span>
                <span v-if="agentsFor(block.kind, item.id).length">
                  被 {{ agentsFor(block.kind, item.id).length }} 个智能体使用
                </span>
                <span v-else>还没有智能体绑定</span>
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <button
                v-if="block.kind === 'connectors'"
                type="button"
                class="h-7 rounded-md px-2 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                @click="openConnectorEditor(item.id)"
              >
                编辑
              </button>
              <button
                type="button"
                class="h-7 rounded-md px-2 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                @click="openDir(block.kind)"
              >
                打开位置
              </button>
              <button
                type="button"
                class="h-7 rounded-md px-2 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)] hover:text-[var(--ec-danger)]"
                :disabled="busy !== ''"
                @click="remove(block.kind, item)"
              >
                移除
              </button>
            </div>
          </div>
          <p v-if="!block.items.length" class="px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]">
            {{ query.trim() ? '没有匹配的条目' : `暂无${kindLabel[block.kind]}` }}
          </p>
        </div>
      </div>
    </div>

    <ConnectorEditorDialog
      v-model:show="connectorEditorOpen"
      :slug="connectorEditorSlug"
      :create="connectorEditorCreate"
      @saved="onConnectorSaved"
    />

    <ExternalSkillPicker
      v-if="externalSource"
      :show="true"
      :source="externalSource"
      @update:show="externalSource = ''"
      @imported="load"
    />
  </div>
</template>
