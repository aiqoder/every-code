<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiPopover from '@/components/ui/UiPopover.vue'
import {
  createLlmModel,
  listInputCapabilities,
  listRemoteModels,
  updateLlmModel,
  type LlmModel,
  type ModelPayload
} from '@/api/llm'
import { nonNegative, requiredText } from '@/lib/formCheck'
import { apiErrorText } from '@/lib/apiError'
import {
  matchModelPreset,
  type ModelPreset,
  type ProviderPreset
} from '@/lib/providerPresets'

const props = defineProps<{
  show: boolean
  providerId: number
  providerName: string
  model?: LlmModel | null
  /** 服务端下发的内置厂商预置，用于名称解析。 */
  providers: ProviderPreset[]
  /** 服务端下发的模型能力预置。 */
  presets: ModelPreset[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  saved: []
}>()

const reasoningEfforts = ['low', 'medium', 'high']
const capLabel: Record<string, string> = {
  text: '文本',
  image: '图片',
  pdf: 'PDF'
}

const editing = computed(() => !!props.model?.id)
const title = computed(() => (editing.value ? '编辑模型' : '添加模型'))
const form = reactive({
  name: '',
  attachment: false,
  reasoning: false,
  reasoningOptions: [''] as string[],
  temperature: false,
  inputCapabilities: [] as string[],
  inputContextLimit: '200000',
  outputContextLimit: '0',
  inputPrice: '0',
  outputPrice: '0',
  cachePrice: '0'
})
const showAdvanced = ref(false)
/** 当前模型名命中的预置，仅用于提示，不覆盖用户已改过的字段。 */
const matchedPreset = ref<ModelPreset | null>(null)
const capabilities = ref<string[]>(['text', 'image', 'pdf'])
const remoteModels = ref<string[]>([])
const modelsLoading = ref(false)
const suggestOpen = ref(false)
/** 模型名称输入框的锚点，建议列表由 UiPopover 挂到 body 上渲染，避免被弹窗裁切。 */
const nameAnchorRef = ref<HTMLElement | null>(null)
const err = ref('')
const nameError = ref('')
const saving = ref(false)
let loadSeq = 0

const suggestions = computed(() => {
  const query = form.name.trim().toLowerCase()
  const list = remoteModels.value
  const matched = query ? list.filter((item) => item.toLowerCase().includes(query)) : list
  return matched.slice(0, 12)
})

watch(
  () => props.show,
  (open) => {
    if (open) void load()
  }
)

watch(
  () => form.reasoning,
  (on) => {
    // 命中预置时尊重预置的档位，不再塞默认 low/medium/high。
    if (!on || matchedPreset.value) return
    const options = form.reasoningOptions.map((item) => item.trim()).filter(Boolean)
    if (!options.length) form.reasoningOptions = [...reasoningEfforts]
  }
)

function resetForm(): void {
  const row = props.model
  matchedPreset.value = null
  form.name = row?.name || ''
  form.attachment = !!row?.attachment
  form.reasoning = !!row?.reasoning
  form.reasoningOptions = row?.reasoningOptions?.length ? [...row.reasoningOptions] : ['']
  form.temperature = !!row?.temperature
  form.inputCapabilities = [...(row?.inputCapabilities || [])]
  form.inputContextLimit = String(row?.inputContextLimit ?? 200000)
  form.outputContextLimit = String(row?.outputContextLimit ?? 0)
  form.inputPrice = String(row?.inputPrice ?? 0)
  form.outputPrice = String(row?.outputPrice ?? 0)
  form.cachePrice = String(row?.cachePrice ?? 0)
  nameError.value = ''
  err.value = ''
  showAdvanced.value = false
  suggestOpen.value = false
  if (row) expandAdvancedIfCustomized()
  if (row?.name) matchedPreset.value = findPreset(row.name)
}

function findPreset(name: string): ModelPreset | null {
  return matchModelPreset(props.providerName, name, props.providers, props.presets) || null
}

/** 表单还是初始默认值时，才允许用预置覆盖，避免冲掉用户手改。 */
function formIsPristine(): boolean {
  return (
    !form.attachment &&
    !form.reasoning &&
    !form.temperature &&
    form.inputCapabilities.length === 0 &&
    form.inputContextLimit === '200000' &&
    form.outputContextLimit === '0'
  )
}

function applyPreset(preset: ModelPreset): void {
  form.attachment = preset.attachment
  form.reasoning = preset.reasoning
  form.reasoningOptions = preset.reasoningOptions.length ? [...preset.reasoningOptions] : ['']
  form.temperature = preset.temperature
  form.inputCapabilities = [...preset.inputCapabilities]
  form.inputContextLimit = String(preset.inputContextLimit)
  form.outputContextLimit = String(preset.outputContextLimit)
}

/** 按模型名刷新预置提示；新增模型且表单未被改动时自动填充。 */
function syncPreset(name: string, fill: boolean): void {
  matchedPreset.value = findPreset(name)
  if (!fill || editing.value || !matchedPreset.value) return
  if (!formIsPristine()) return
  applyPreset(matchedPreset.value)
}

function formatLimit(value: number): string {
  if (value >= 1000000 && value % 1000000 === 0) return `${value / 1000000}M`
  if (value >= 1000) return `${Math.round(value / 1000)}K`
  return String(value)
}

function presetSummary(preset: ModelPreset): string {
  const parts: string[] = []
  if (preset.attachment) {
    const caps = preset.inputCapabilities.map(capText)
    parts.push(caps.length ? `附件（${caps.join('、')}）` : '附件')
  }
  if (preset.reasoning) {
    parts.push(preset.reasoningOptions.length ? `推理 ${preset.reasoningOptions.join('/')}` : '推理')
  }
  if (preset.temperature) parts.push('温度调节')
  if (preset.inputContextLimit > 0) parts.push(`上下文 ${formatLimit(preset.inputContextLimit)}`)
  return parts.join('，') || '纯文本'
}

function onNameTyped(): void {
  nameError.value = ''
  suggestOpen.value = true
  syncPreset(form.name, false)
}

function onNameBlur(): void {
  syncPreset(form.name, true)
}

function expandAdvancedIfCustomized(): void {
  showAdvanced.value =
    form.attachment ||
    form.reasoning ||
    form.temperature ||
    form.inputContextLimit !== '200000' ||
    Number(form.outputContextLimit) > 0 ||
    Number(form.inputPrice) > 0 ||
    Number(form.outputPrice) > 0 ||
    Number(form.cachePrice) > 0
}

async function load(): Promise<void> {
  resetForm()
  try {
    capabilities.value = await listInputCapabilities()
  } catch {
    capabilities.value = ['text', 'image', 'pdf']
  }
  await loadRemote(props.providerId)
}

async function loadRemote(providerId: number): Promise<void> {
  const seq = ++loadSeq
  if (!providerId) {
    remoteModels.value = []
    return
  }
  modelsLoading.value = true
  try {
    const list = await listRemoteModels(providerId)
    if (seq !== loadSeq) return
    remoteModels.value = list
  } catch {
    if (seq !== loadSeq) return
    remoteModels.value = []
  } finally {
    if (seq === loadSeq) modelsLoading.value = false
  }
}

function close(): void {
  if (saving.value) return
  emit('update:show', false)
}

function onShow(value: boolean): void {
  if (!value) close()
  else emit('update:show', true)
}

function pickName(name: string): void {
  form.name = name
  nameError.value = ''
  suggestOpen.value = false
  syncPreset(name, true)
}

function setCap(opt: string, checked: boolean): void {
  const index = form.inputCapabilities.indexOf(opt)
  if (checked && index < 0) form.inputCapabilities.push(opt)
  else if (!checked && index >= 0) form.inputCapabilities.splice(index, 1)
}

function addReasoningOption(): void {
  form.reasoningOptions.push('')
}

function removeReasoningOption(index: number): void {
  form.reasoningOptions.splice(index, 1)
}

function capText(opt: string): string {
  return capLabel[opt] || opt
}

async function submit(): Promise<void> {
  nameError.value = requiredText(form.name, '请选择或输入模型名称')
  if (!props.providerId) {
    err.value = '请先开启并保存供应商'
    return
  }
  const limitError =
    nonNegative(form.inputContextLimit, '输入上下文') ||
    nonNegative(form.outputContextLimit, '输出上下文') ||
    nonNegative(form.inputPrice, '输入价格') ||
    nonNegative(form.outputPrice, '输出价格') ||
    nonNegative(form.cachePrice, '缓存价格')
  if (limitError) {
    err.value = limitError
    showAdvanced.value = true
    return
  }
  if (nameError.value) return
  saving.value = true
  err.value = ''
  const payload: ModelPayload = {
    providerId: props.providerId,
    name: form.name.trim(),
    attachment: form.attachment,
    reasoning: form.reasoning,
    reasoningOptions: form.reasoning
      ? form.reasoningOptions.map((item) => item.trim()).filter(Boolean)
      : [],
    temperature: form.temperature,
    inputCapabilities: form.attachment ? form.inputCapabilities : [],
    inputContextLimit: Number(form.inputContextLimit) || 0,
    outputContextLimit: Number(form.outputContextLimit) || 0,
    inputPrice: Number(form.inputPrice) || 0,
    outputPrice: Number(form.outputPrice) || 0,
    cachePrice: Number(form.cachePrice) || 0
  }
  try {
    if (editing.value && props.model?.id) await updateLlmModel(props.model.id, payload)
    else await createLlmModel(payload)
    emit('saved')
    emit('update:show', false)
  } catch (e) {
    err.value = apiErrorText(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="title"
    width="560px"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="onShow"
  >
    <form id="model-config-form" class="grid gap-3.5" @submit.prevent="submit">
      <p v-if="err" class="text-sm text-[var(--ec-danger)]">{{ err }}</p>
      <p class="text-[13px] text-[var(--ec-fg-muted)]">供应商：{{ providerName }}</p>
      <label class="grid gap-1.5">
        <span class="text-[13px] text-[var(--ec-fg-muted)]">模型名称</span>
        <span ref="nameAnchorRef" class="relative block">
          <UiField
            v-model="form.name"
            :invalid="!!nameError"
            :placeholder="modelsLoading ? '正在拉取远程模型…' : '选择或直接输入'"
            autocomplete="off"
            @focus="suggestOpen = true"
            @update:model-value="onNameTyped"
            @change="onNameBlur"
          />
        </span>
        <UiPopover v-model:open="suggestOpen" :anchor="nameAnchorRef" match-width :max-height="208">
          <ul class="m-0 grid list-none gap-0.5 p-1">
            <li v-if="modelsLoading" class="px-2 py-1.5 text-sm text-[var(--ec-fg-muted)]">
              正在拉取远程模型…
            </li>
            <li v-else-if="!suggestions.length" class="px-2 py-1.5 text-sm text-[var(--ec-fg-muted)]">
              没有匹配的模型，可直接输入
            </li>
            <template v-else>
              <li v-for="item in suggestions" :key="item">
                <button
                  type="button"
                  class="block w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-[var(--surface-hover)]"
                  @click="pickName(item)"
                >
                  {{ item }}
                </button>
              </li>
            </template>
          </ul>
        </UiPopover>
        <span v-if="nameError" class="text-xs text-[var(--ec-danger)]">{{ nameError }}</span>
        <span v-else-if="matchedPreset" class="text-xs text-[var(--ec-fg-muted)]">
          内置预置：{{ presetSummary(matchedPreset) }}（新增时会自动填充，可在高级设置中修改）
        </span>
      </label>
      <button
        type="button"
        class="justify-self-start px-0 text-[13px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
        :aria-expanded="showAdvanced"
        @click="showAdvanced = !showAdvanced"
      >
        <span class="mr-1 inline-block transition-transform" :class="showAdvanced ? 'rotate-90' : ''">›</span>
        高级设置（能力、上下文、价格）
      </button>
      <div v-show="showAdvanced" class="grid gap-3.5 rounded-[12px] border border-[var(--ec-border)] p-3.5">
        <label class="flex items-center gap-2 text-sm">
          <input v-model="form.attachment" type="checkbox" class="h-4 w-4 accent-[var(--ec-accent)]" />
          支持附件
        </label>
        <div v-if="form.attachment" class="grid gap-1.5">
          <span class="text-[13px] text-[var(--ec-fg-muted)]">输入能力</span>
          <div class="flex flex-wrap gap-x-4 gap-y-2">
            <label v-for="opt in capabilities" :key="opt" class="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                class="h-4 w-4 accent-[var(--ec-accent)]"
                :checked="form.inputCapabilities.includes(opt)"
                @change="setCap(opt, ($event.target as HTMLInputElement).checked)"
              />
              {{ capText(opt) }}
            </label>
          </div>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <input v-model="form.reasoning" type="checkbox" class="h-4 w-4 accent-[var(--ec-accent)]" />
          支持推理
        </label>
        <div v-if="form.reasoning" class="grid gap-2">
          <span class="text-[13px] text-[var(--ec-fg-muted)]">推理选项</span>
          <div v-for="(_, index) in form.reasoningOptions" :key="index" class="flex items-center gap-2">
            <UiField v-model="form.reasoningOptions[index]" placeholder="如 low / medium / high" />
            <button
              type="button"
              class="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
              @click="removeReasoningOption(index)"
            >
              删除
            </button>
          </div>
          <button
            type="button"
            class="justify-self-start rounded-md border border-[var(--ec-border)] px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ec-fg)]"
            @click="addReasoningOption"
          >
            追加选项
          </button>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <input v-model="form.temperature" type="checkbox" class="h-4 w-4 accent-[var(--ec-accent)]" />
          温度调节
        </label>
        <div class="grid grid-cols-2 gap-3">
          <label class="grid gap-1.5">
            <span class="text-[13px] text-[var(--ec-fg-muted)]">输入上下文</span>
            <UiField v-model="form.inputContextLimit" type="number" :min="0" :step="1000" />
          </label>
          <label class="grid gap-1.5">
            <span class="text-[13px] text-[var(--ec-fg-muted)]">输出上下文（0 不限制）</span>
            <UiField v-model="form.outputContextLimit" type="number" :min="0" :step="1000" />
          </label>
          <label class="grid gap-1.5">
            <span class="text-[13px] text-[var(--ec-fg-muted)]">输入价格</span>
            <UiField v-model="form.inputPrice" type="number" :min="0" step="0.000001" />
          </label>
          <label class="grid gap-1.5">
            <span class="text-[13px] text-[var(--ec-fg-muted)]">输出价格</span>
            <UiField v-model="form.outputPrice" type="number" :min="0" step="0.000001" />
          </label>
          <label class="grid gap-1.5">
            <span class="text-[13px] text-[var(--ec-fg-muted)]">缓存价格</span>
            <UiField v-model="form.cachePrice" type="number" :min="0" step="0.000001" />
          </label>
        </div>
      </div>
    </form>
    <template #footer>
      <UiButton :disabled="saving" @click="close">取消</UiButton>
      <UiButton
        type="primary"
        attr-type="submit"
        form="model-config-form"
        :loading="saving"
        :disabled="saving"
      >
        {{ saving ? '保存中…' : '保存' }}
      </UiButton>
    </template>
  </UiDialog>
</template>
