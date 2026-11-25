<script setup lang="ts">
import { ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useMessage } from '@/components/ui/feedback'
import type { ConnectorConfig } from '@shared/capability'

const props = defineProps<{
  show: boolean
  /** 连接器标识，就是 connectors/<slug>.json 的文件名 */
  slug: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  saved: [config: ConnectorConfig]
}>()

const message = useMessage()

/** 表单 / JSON 双模式：和连接器管理页一样，两种都能编辑、切换时互相同步。 */
type EditorMode = 'form' | 'json'
const mode = ref<EditorMode>('form')
const loading = ref(false)
const saving = ref(false)

const form = ref<ConnectorConfig>(emptyConfig())
const jsonText = ref('')
const jsonError = ref('')
/** 保存原样透传的工具勾选，避免编辑配置时把工具选择冲掉。 */
const tools = ref<string[]>([])

function emptyConfig(): ConnectorConfig {
  return {
    name: '',
    description: '',
    transport: 'stdio',
    command: '',
    args: [],
    env: {},
    url: '',
    headers: {},
    enabled: true,
    tools: []
  }
}

const argsText = ref('')
const envText = ref('')
const headersText = ref('')

function pairsToText(map: Record<string, string>): string {
  return Object.entries(map)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
}

function textToPairs(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf('=')
    const key = index === -1 ? trimmed : trimmed.slice(0, index)
    const value = index === -1 ? '' : trimmed.slice(index + 1)
    if (key.trim()) out[key.trim()] = value.trim()
  }
  return out
}

function applyConfig(config: ConnectorConfig): void {
  form.value = { ...config }
  tools.value = config.tools || []
  argsText.value = (config.args || []).join('\n')
  envText.value = pairsToText(config.env || {})
  headersText.value = pairsToText(config.headers || {})
  jsonText.value = JSON.stringify(config, null, 2)
  jsonError.value = ''
}

async function load(): Promise<void> {
  if (!props.slug) return
  loading.value = true
  jsonError.value = ''
  try {
    const config = await window.api.capability.readConnector(props.slug)
    applyConfig({ ...emptyConfig(), ...config })
  } catch (err) {
    message.error(err instanceof Error ? err.message : '读取连接器失败')
  } finally {
    loading.value = false
  }
}

watch(
  () => props.show,
  (show) => {
    if (!show) return
    mode.value = 'form'
    void load()
  },
  { immediate: true }
)

/** 收集表单值，切到 JSON 时同步过去。 */
function configFromForm(): ConnectorConfig {
  return {
    ...form.value,
    args: argsText.value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
    env: textToPairs(envText.value),
    headers: textToPairs(headersText.value),
    tools: tools.value
  }
}

function switchMode(next: EditorMode): void {
  if (next === mode.value) return
  jsonError.value = ''
  if (next === 'json') {
    jsonText.value = JSON.stringify(configFromForm(), null, 2)
    mode.value = 'json'
    return
  }
  try {
    const parsed = JSON.parse(jsonText.value) as Partial<ConnectorConfig>
    applyConfig({ ...emptyConfig(), ...parsed, tools: tools.value } as ConnectorConfig)
    mode.value = 'form'
  } catch (err) {
    jsonError.value = err instanceof Error ? err.message : String(err)
  }
}

async function save(): Promise<void> {
  if (saving.value) return
  let config: ConnectorConfig
  if (mode.value === 'json') {
    try {
      const parsed = JSON.parse(jsonText.value) as Partial<ConnectorConfig>
      config = { ...emptyConfig(), ...parsed, tools: tools.value } as ConnectorConfig
    } catch (err) {
      jsonError.value = err instanceof Error ? err.message : String(err)
      return
    }
  } else {
    config = configFromForm()
  }
  if (!config.command.trim() && !config.url.trim()) {
    message.warning('stdio 填 command，http/sse 填 url')
    return
  }
  saving.value = true
  jsonError.value = ''
  try {
    const saved = await window.api.capability.saveConnector(props.slug, config)
    message.success('已保存连接器配置')
    emit('saved', saved)
    emit('update:show', false)
  } catch (err) {
    const text = err instanceof Error ? err.message : '保存失败'
    if (mode.value === 'json') jsonError.value = text
    else message.error(text)
  } finally {
    saving.value = false
  }
}

const fieldClass =
  'w-full rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2.5 py-1.5 text-sm text-[var(--ec-fg)] outline-none focus:border-[var(--ec-accent)]'
const labelClass = 'mb-1 block text-[11px] text-[var(--ec-fg-muted)]'
</script>

<template>
  <UiDialog
    :show="show"
    :title="`编辑连接器 · ${slug}.json`"
    width="640px"
    @update:show="(value) => emit('update:show', value)"
  >
    <div class="space-y-3">
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="rounded-md px-2.5 py-1 text-xs"
          :class="
            mode === 'form'
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
              : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          @click="switchMode('form')"
        >
          表单
        </button>
        <button
          type="button"
          class="rounded-md px-2.5 py-1 text-xs"
          :class="
            mode === 'json'
              ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
              : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          @click="switchMode('json')"
        >
          JSON
        </button>
        <span class="flex-1" />
        <label class="flex items-center gap-1.5 text-xs text-[var(--ec-fg-muted)]">
          <input v-model="form.enabled" type="checkbox" class="h-3.5 w-3.5 accent-[var(--ec-accent)]" />
          启用
        </label>
      </div>

      <p v-if="loading" class="py-6 text-center text-xs text-[var(--ec-fg-muted)]">读取中…</p>

      <div v-else-if="mode === 'form'" class="space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <label>
            <span :class="labelClass">名称</span>
            <input v-model="form.name" :class="fieldClass" placeholder="filesystem" />
          </label>
          <label>
            <span :class="labelClass">传输方式</span>
            <select v-model="form.transport" :class="fieldClass">
              <option value="stdio">stdio</option>
              <option value="http">http</option>
              <option value="sse">sse</option>
            </select>
          </label>
        </div>
        <label class="block">
          <span :class="labelClass">简介</span>
          <input v-model="form.description" :class="fieldClass" placeholder="读写本机文件" />
        </label>

        <template v-if="form.transport === 'stdio'">
          <label class="block">
            <span :class="labelClass">命令</span>
            <input v-model="form.command" :class="fieldClass" placeholder="npx" />
          </label>
          <label class="block">
            <span :class="labelClass">参数（一行一个）</span>
            <textarea
              v-model="argsText"
              :class="fieldClass"
              rows="3"
              placeholder="-y&#10;@modelcontextprotocol/server-filesystem"
            />
          </label>
          <label class="block">
            <span :class="labelClass">环境变量（KEY=VALUE，一行一个）</span>
            <textarea v-model="envText" :class="fieldClass" rows="3" placeholder="TOKEN=xxx" />
          </label>
        </template>
        <template v-else>
          <label class="block">
            <span :class="labelClass">地址</span>
            <input v-model="form.url" :class="fieldClass" placeholder="https://example.com/mcp" />
          </label>
          <label class="block">
            <span :class="labelClass">请求头（KEY=VALUE，一行一个）</span>
            <textarea v-model="headersText" :class="fieldClass" rows="3" placeholder="Authorization=Bearer xxx" />
          </label>
        </template>
      </div>

      <div v-else class="space-y-2">
        <textarea
          v-model="jsonText"
          class="h-80 w-full resize-y rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-canvas-inset)] p-3 font-mono text-[11px] leading-5 text-[var(--ec-fg)] outline-none focus:border-[var(--ec-accent)]"
          spellcheck="false"
        />
        <p v-if="jsonError" class="text-[11px] text-[var(--ec-danger)]">{{ jsonError }}</p>
      </div>

      <div class="flex items-center justify-end gap-2">
        <button
          type="button"
          class="rounded-md px-3 py-1.5 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
          @click="emit('update:show', false)"
        >
          取消
        </button>
        <button
          type="button"
          class="rounded-md bg-[var(--ec-accent)] px-3 py-1.5 text-xs text-[var(--ec-on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
          :disabled="saving || loading"
          @click="save"
        >
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>
  </UiDialog>
</template>
