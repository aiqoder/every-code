<script setup lang="ts">
import { computed, nextTick, ref, watch, type Component } from 'vue'
import { onClickOutside } from '@vueuse/core'
import ChevronDownIcon from '@/components/icons/ChevronDownIcon.vue'
import ChevronLeftIcon from '@/components/icons/ChevronLeftIcon.vue'
import ChevronRightIcon from '@/components/icons/ChevronRightIcon.vue'
import CheckMarkIcon from '@/components/icons/CheckMarkIcon.vue'
import SearchIcon from '@/components/icons/SearchIcon.vue'
import XIcon from '@/components/icons/XIcon.vue'
import SlidersIcon from '@/components/icons/SlidersIcon.vue'
import { brandKind, brandMark } from '@/components/icons/brand/marks'
import GenericMark from '@/components/icons/brand/GenericMark.vue'
import { useAnchoredPop } from '@/components/ui/useAnchoredPop'
import { loadPinyin, normalizeForMatch, pinyinIndexOf, type PinyinFn } from '@/lib/fuzzyMatch'
import type { ModelItem } from '@/api/catalog'

/**
 * 模型选择器（区块 `.model-picker`）。
 *
 * 一级面板选模型；底部两行「思考强度 / 上下文窗口」点进去是二级面板，
 * 在同一浮层里切换视图。选项都来自模型能力（reasoningOptions、inputContextLimit），
 * 只允许服务端会接受的组合：档位必在选项里，窗口只能 ≤ 模型上限。
 */
const props = withDefaults(
  defineProps<{
    models: ModelItem[]
    modelId: number | null
    /** 当前思考强度；空串 = 跟随模型默认 */
    reasoningEffort: string
    /** 当前上下文窗口；0 = 模型上限 */
    contextLimit: number
    /** 思考档位 → 显示名，由服务端 presets 下发 */
    effortLabels?: Record<string, string>
    /** 上下文窗口候选，由服务端 presets 下发 */
    contextWindows?: Array<{ value: number; label: string }>
    /** 卡片收窄时触发器只留厂商图标 */
    condensed?: boolean
    placeholder?: string
  }>(),
  { condensed: false, placeholder: '模型', effortLabels: () => ({}), contextWindows: () => [] }
)

const emit = defineEmits<{
  'update:modelId': [value: number]
  'update:reasoningEffort': [value: string]
  'update:contextLimit': [value: number]
  'configure-model': []
}>()

const open = ref(false)
const view = ref<'main' | 'effort' | 'context'>('main')
const triggerRef = ref<HTMLElement | null>(null)
const popRef = ref<HTMLElement | null>(null)
const { style: popStyle, prepare } = useAnchoredPop(open, triggerRef, popRef, () => false, {
  maxHeight: 380,
  maxWidth: 320
})

onClickOutside(
  triggerRef,
  () => {
    open.value = false
  },
  { ignore: [popRef] }
)

const selected = computed(() => props.models.find((item) => item.id === props.modelId) || null)
const selectedMark = computed(() => {
  const model = selected.value
  if (!model) return null
  return brandMark(brandKind(`${model.providerName || ''} ${model.name}`))
})
/** 官方标记认不出时用首字母色块兜底，名称取供应商名让同厂模型同色。 */
const selectedMarkName = computed(() => {
  const model = selected.value
  if (!model) return ''
  return model.providerName || model.name
})
const showCondensed = computed(() => props.condensed && !!selected.value)

function modelLabel(model: ModelItem): string {
  return model.providerName ? `${model.providerName} / ${model.name}` : model.name
}

function toggle(): void {
  if (!props.models.length) return
  if (!open.value) prepare()
  open.value = !open.value
  if (open.value) view.value = 'main'
}

function pickModel(model: ModelItem): void {
  emit('update:modelId', model.id)
  open.value = false
}

/* ---------- 一级面板搜索 ---------- */
const SEARCH_THRESHOLD = 10
const searchOn = computed(() => props.models.length > SEARCH_THRESHOLD)
const query = ref('')
const searchRef = ref<HTMLInputElement | null>(null)
const pinyinReady = ref(0)
let pinyin: PinyinFn | null = null

async function ensurePinyin(): Promise<void> {
  if (pinyin) return
  const fn = await loadPinyin()
  if (!fn || pinyin) return
  pinyin = fn
  pinyinReady.value += 1
}

function matches(model: ModelItem, keyword: string): boolean {
  if (!keyword) return true
  const text = modelLabel(model)
  if (normalizeForMatch(text).includes(keyword)) return true
  const index = pinyinIndexOf(text, pinyin)
  return !!index && (index.full.includes(keyword) || index.initials.includes(keyword))
}

const visibleModels = computed(() => {
  void pinyinReady.value
  if (!searchOn.value) return props.models
  const keyword = normalizeForMatch(query.value)
  if (!keyword) return props.models
  return props.models.filter((model) => matches(model, keyword))
})

watch(open, async (value) => {
  query.value = ''
  if (!value || !searchOn.value) return
  await nextTick()
  searchRef.value?.focus()
  void ensurePinyin()
})

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.stopPropagation()
    if (query.value) {
      query.value = ''
      return
    }
    open.value = false
    return
  }
  if (event.key !== 'Enter') return
  event.preventDefault()
  const first = visibleModels.value[0]
  if (first) pickModel(first)
}

/* ---------- 思考强度 ---------- */
/** 档位中文名由服务端 presets 下发；认不出的档位原样显示英文值。 */
function effortLabel(effort: string): string {
  if (!effort) return '默认'
  return props.effortLabels?.[effort] || effort
}

/** 当前模型允许的档位；不支持推理或没有选项时为空。 */
const effortOptions = computed(() => {
  const model = selected.value
  if (!model?.reasoning) return []
  return model.reasoningOptions || []
})

const effortValue = computed(() => {
  if (!props.reasoningEffort) return ''
  return effortOptions.value.includes(props.reasoningEffort) ? props.reasoningEffort : ''
})

function pickEffort(effort: string): void {
  emit('update:reasoningEffort', effort)
  view.value = 'main'
}

/* ---------- 上下文窗口 ---------- */
/** 与服务端 runOptionsFloor 对齐：再小连系统提示都放不下。 */
const CONTEXT_FLOOR = 16384

/**
 * 把 token 数写成习惯叫法（1000000 → 1M）。仅用于兜底和「默认（…）」这类动态文案：
 * 按千进位而不是 1024，否则 1000000 会显示成别扭的 977K。
 */
function formatTokens(value: number): string {
  if (value >= 1000000) return `${Math.round((value / 1000000) * 10) / 10}M`
  if (value >= 1000) return `${Math.round(value / 1000)}K`
  return String(value)
}

const maxContext = computed(() => selected.value?.inputContextLimit ?? 0)

/** 候选窗口完全由服务端下发，只保留不超过模型上限（且 ≥ 服务端下限）的项。 */
const contextOptions = computed(() => {
  const max = maxContext.value
  if (max <= CONTEXT_FLOOR) return []
  return props.contextWindows
    .filter((item) => item.value < max && item.value >= CONTEXT_FLOOR)
    .sort((a, b) => a.value - b.value)
})

const contextValue = computed(() => {
  if (!props.contextLimit) return 0
  return props.contextLimit <= maxContext.value ? props.contextLimit : 0
})

/** 选中值对应的文案：优先用服务端给的 label，否则兜底格式化。 */
function contextLabel(value: number): string {
  if (!value) {
    return maxContext.value > 0 ? `默认（${contextOptionLabel(maxContext.value)}）` : '默认'
  }
  return contextOptionLabel(value)
}

function contextOptionLabel(value: number): string {
  const hit = props.contextWindows.find((item) => item.value === value)
  return hit?.label || formatTokens(value)
}

function pickContext(value: number): void {
  emit('update:contextLimit', value)
  view.value = 'main'
}

function openEffort(): void {
  if (!selected.value) return
  view.value = 'effort'
}

function openContext(): void {
  if (!selected.value) return
  view.value = 'context'
}

function configure(): void {
  open.value = false
  emit('configure-model')
}

function markFor(model: ModelItem): Component | null {
  return brandMark(brandKind(`${model.providerName || ''} ${model.name}`))
}
</script>

<template>
  <!-- 区块: 模型选择器 · .model-picker -->
  <div ref="triggerRef" class="model-picker">
    <button
      type="button"
      class="model-picker__trigger"
      :class="{ 'is-open': open, 'is-condensed': showCondensed }"
      :disabled="!models.length"
      :title="showCondensed ? (selected ? modelLabel(selected) : undefined) : undefined"
      :aria-label="showCondensed ? (selected ? modelLabel(selected) : undefined) : undefined"
      :aria-expanded="open"
      aria-haspopup="listbox"
      @click="toggle"
    >
      <template v-if="showCondensed">
        <component :is="selectedMark" v-if="selectedMark" class="model-picker__condensed" />
        <GenericMark v-else :name="selectedMarkName" class="model-picker__condensed" />
      </template>
      <template v-else>
        <span class="model-picker__label" :class="{ 'is-placeholder': !selected }">
          <component :is="selectedMark" v-if="selectedMark" class="model-picker__mark" />
          <GenericMark v-else-if="selected" :name="selectedMarkName" class="model-picker__mark" />
          <span class="model-picker__label-text">{{
            selected ? modelLabel(selected) : placeholder
          }}</span>
        </span>
        <ChevronDownIcon class="model-picker__chevron" />
      </template>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="popRef"
        class="model-picker__pop"
        :class="{ 'has-query': !!query }"
        role="listbox"
        :style="popStyle"
        @click.stop
      >
        <!-- 一级：模型列表 -->
        <template v-if="view === 'main'">
          <div v-if="searchOn" class="model-picker__search">
            <SearchIcon class="model-picker__search-icon" />
            <input
              ref="searchRef"
              v-model="query"
              type="text"
              class="model-picker__search-input"
              placeholder="搜索模型"
              spellcheck="false"
              autocomplete="off"
              @keydown="onSearchKeydown"
            />
            <button
              v-if="query"
              type="button"
              class="model-picker__search-clear"
              aria-label="清空搜索"
              @click="query = ''"
            >
              <XIcon />
            </button>
          </div>
          <div class="model-picker__list">
            <button
              v-for="model in visibleModels"
              :key="model.id"
              type="button"
              role="option"
              class="model-picker__opt"
              :class="{ 'is-on': model.id === modelId }"
              :aria-selected="model.id === modelId"
              @click="pickModel(model)"
            >
              <component
                :is="markFor(model)"
                v-if="markFor(model)"
                class="model-picker__opt-mark"
              />
              <GenericMark
                v-else
                :name="model.providerName || model.name"
                class="model-picker__opt-mark"
              />
              <span class="model-picker__opt-label">{{ modelLabel(model) }}</span>
              <CheckMarkIcon v-if="model.id === modelId" class="model-picker__check" />
            </button>
            <p v-if="!visibleModels.length" class="model-picker__empty">没有匹配的模型</p>
          </div>
          <div class="model-picker__section">
            <button
              type="button"
              class="model-picker__row"
              :class="{ 'is-disabled': !selected || !effortOptions.length }"
              :disabled="!selected || !effortOptions.length"
              @click="openEffort"
            >
              <span class="model-picker__row-label">思考强度</span>
              <span class="model-picker__row-value">{{ effortLabel(effortValue) }}</span>
              <ChevronRightIcon class="model-picker__row-arrow" />
            </button>
            <button
              type="button"
              class="model-picker__row"
              :class="{ 'is-disabled': !selected || !contextOptions.length }"
              :disabled="!selected || !contextOptions.length"
              @click="openContext"
            >
              <span class="model-picker__row-label">上下文窗口</span>
              <span class="model-picker__row-value">{{ contextLabel(contextValue) }}</span>
              <ChevronRightIcon class="model-picker__row-arrow" />
            </button>
          </div>
          <div class="model-picker__section">
            <button type="button" class="model-picker__row" @click="configure">
              <SlidersIcon class="model-picker__row-icon" />
              <span class="model-picker__row-label">配置自定义模型…</span>
            </button>
          </div>
        </template>

        <!-- 二级：思考强度 -->
        <template v-else-if="view === 'effort'">
          <button type="button" class="model-picker__back" @click="view = 'main'">
            <ChevronLeftIcon class="model-picker__back-icon" />
            思考强度
          </button>
          <div class="model-picker__list">
            <button v-if="!effortOptions.length" type="button" class="model-picker__opt" disabled>
              <span class="model-picker__opt-label">当前模型不支持思考强度</span>
            </button>
            <button
              v-else
              type="button"
              role="option"
              class="model-picker__opt"
              :class="{ 'is-on': effortValue === '' }"
              :aria-selected="effortValue === ''"
              @click="pickEffort('')"
            >
              <span class="model-picker__opt-label">跟随模型默认</span>
              <CheckMarkIcon v-if="effortValue === ''" class="model-picker__check" />
            </button>
            <button
              v-for="effort in effortOptions"
              :key="effort"
              type="button"
              role="option"
              class="model-picker__opt"
              :class="{ 'is-on': effortValue === effort }"
              :aria-selected="effortValue === effort"
              @click="pickEffort(effort)"
            >
              <span class="model-picker__opt-label">{{ effortLabel(effort) }}</span>
              <CheckMarkIcon v-if="effortValue === effort" class="model-picker__check" />
            </button>
          </div>
        </template>

        <!-- 二级：上下文窗口 -->
        <template v-else>
          <button type="button" class="model-picker__back" @click="view = 'main'">
            <ChevronLeftIcon class="model-picker__back-icon" />
            上下文窗口
          </button>
          <div class="model-picker__list">
            <button
              type="button"
              role="option"
              class="model-picker__opt"
              :class="{ 'is-on': contextValue === 0 }"
              :aria-selected="contextValue === 0"
              @click="pickContext(0)"
            >
              <span class="model-picker__opt-label">{{ contextLabel(0) }}</span>
              <CheckMarkIcon v-if="contextValue === 0" class="model-picker__check" />
            </button>
            <button
              v-for="option in contextOptions"
              :key="option.value"
              type="button"
              role="option"
              class="model-picker__opt"
              :class="{ 'is-on': contextValue === option.value }"
              :aria-selected="contextValue === option.value"
              @click="pickContext(option.value)"
            >
              <span class="model-picker__opt-label">{{ option.label }}</span>
              <CheckMarkIcon v-if="contextValue === option.value" class="model-picker__check" />
            </button>
          </div>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* 触发按钮复刻 UiSelect 的 ghost 外观，保持底栏一排控件的高度与密度一致 */
.model-picker {
  display: inline-block;
  max-width: 100%;
  min-width: 0;
}

.model-picker__trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  max-width: 100%;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: var(--ec-text-body);
  text-align: left;
  cursor: pointer;
}

.model-picker__trigger:hover:not(:disabled),
.model-picker__trigger.is-open {
  color: var(--text);
  background: var(--surface-hover);
}

.model-picker__trigger:disabled {
  cursor: default;
  opacity: 0.6;
}

.model-picker__trigger.is-condensed {
  width: 28px;
  height: 28px;
  min-height: 28px;
  justify-content: center;
  padding: 0;
}

.model-picker__condensed {
  width: 18px;
  height: 18px;
}

.model-picker__label {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.model-picker__label.is-placeholder {
  color: var(--text-dim);
}

.model-picker__mark {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.model-picker__label-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-picker__chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  opacity: 0.6;
}

/* 浮层：结构参照 UiSelect 的下拉，多出的两段行用分隔线隔开 */
.model-picker__pop {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
}

.model-picker__search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px 6px 10px;
  border-bottom: 1px solid var(--border);
}

.model-picker__search-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--text-muted);
}

.model-picker__search-input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-meta);
  outline: none;
}

.model-picker__search-input::placeholder {
  color: var(--text-dim);
}

.model-picker__search-clear {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.model-picker__list {
  min-height: 0;
  overflow: auto;
  padding: 4px;
}

.model-picker__opt {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-body);
  text-align: left;
  cursor: pointer;
}

.model-picker__opt:hover:not(:disabled) {
  background: var(--surface-hover);
}

.model-picker__opt.is-on {
  background: var(--accent-soft);
  color: var(--accent);
}

.model-picker__opt:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.model-picker__opt-mark {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
}

.model-picker__opt-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-picker__check {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--accent);
}

.model-picker__empty {
  margin: 0;
  padding: 10px;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
  text-align: center;
}

.model-picker__section {
  padding: 4px;
  border-top: 1px solid var(--border);
}

.model-picker__row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-body);
  text-align: left;
  cursor: pointer;
}

.model-picker__row:hover:not(.is-disabled) {
  background: var(--surface-hover);
}

.model-picker__row.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.model-picker__row-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-picker__row-value {
  flex-shrink: 0;
  color: var(--accent);
  font-size: var(--ec-text-meta);
}

.model-picker__row-arrow {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--text-muted);
}

.model-picker__row-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--text-muted);
}

.model-picker__back {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: var(--ec-text-meta);
  text-align: left;
  cursor: pointer;
}

.model-picker__back:hover {
  color: var(--text);
}

.model-picker__back-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
</style>
