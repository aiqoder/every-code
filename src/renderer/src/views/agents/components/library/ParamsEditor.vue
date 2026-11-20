<script setup lang="ts">
import UiField from '@/components/ui/UiField.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { SelectOption } from '@/components/ui/types'
import type { LibraryParam, ParamType } from '@/api/library'
import { emptyParam } from './rules'

/**
 * 工具参数编辑器，递归支持 object / array(object) 的子字段。
 * 约束与服务端 normalizeParams 一致：只有 object / array(object) 允许子字段，
 * 枚举只对 string/number/integer/boolean 开放，且必须是 JSON 数组。
 */

const props = withDefaults(
  defineProps<{
    modelValue: LibraryParam[]
    depth?: number
    maxDepth?: number
  }>(),
  {
    depth: 0,
    maxDepth: 4
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: LibraryParam[]]
}>()

const TYPE_OPTIONS: SelectOption[] = (
  ['string', 'number', 'integer', 'boolean', 'array', 'object'] as ParamType[]
).map((type) => ({ label: type, value: type }))

const ITEM_TYPE_OPTIONS: SelectOption[] = (
  ['string', 'number', 'integer', 'boolean', 'object'] as ParamType[]
).map((type) => ({ label: `item: ${type}`, value: type }))

const ENUMABLE: ParamType[] = ['string', 'number', 'integer', 'boolean']

function patchAt(index: number, changes: Partial<LibraryParam>): void {
  emit(
    'update:modelValue',
    props.modelValue.map((item, i) => (i === index ? { ...item, ...changes } : item))
  )
}

function removeParam(index: number): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((_, i) => i !== index)
  )
}

function addParam(): void {
  emit('update:modelValue', [...props.modelValue, emptyParam()])
}

function willAllowChildren(type: string, itemType?: string): boolean {
  return type === 'object' || (type === 'array' && itemType === 'object')
}

function onTypeChange(index: number, next: string): void {
  const row = props.modelValue[index]
  if (!row) return
  const changes: Partial<LibraryParam> = { paramType: next }
  if (next === 'array') {
    const allowed = ITEM_TYPE_OPTIONS.some((option) => option.value === row.itemType)
    changes.itemType = allowed ? row.itemType : 'string'
  } else {
    changes.itemType = ''
  }
  const itemType = changes.itemType ?? row.itemType
  changes.children = willAllowChildren(next, itemType) ? row.children : []
  changes.enumValue = ENUMABLE.includes(next as ParamType) ? row.enumValue : ''
  patchAt(index, changes)
}

function onItemTypeChange(index: number, next: string): void {
  const row = props.modelValue[index]
  if (!row) return
  const changes: Partial<LibraryParam> = { itemType: next }
  if (next !== 'object') changes.children = []
  patchAt(index, changes)
}

function setChildren(index: number, value: LibraryParam[]): void {
  patchAt(index, { children: value })
}

function addChild(index: number): void {
  patchAt(index, { children: [...(props.modelValue[index]?.children ?? []), emptyParam()] })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div
      v-for="(param, index) in modelValue"
      :key="index"
      class="flex flex-col gap-2 rounded-lg border border-[var(--ec-border)] p-2.5"
      :class="depth > 0 ? 'border-l-2 border-l-[var(--ec-accent)]' : ''"
    >
      <div class="flex flex-wrap items-center gap-2">
        <div class="min-w-[140px] flex-1">
          <UiField
            :model-value="param.name"
            placeholder="参数名（英文标识）"
            @update:model-value="patchAt(index, { name: $event })"
          />
        </div>
        <div class="w-[118px] shrink-0">
          <UiSelect
            :model-value="param.paramType"
            :options="TYPE_OPTIONS"
            size="small"
            @update:model-value="onTypeChange(index, String($event))"
          />
        </div>
        <div v-if="param.paramType === 'array'" class="w-[128px] shrink-0">
          <UiSelect
            :model-value="param.itemType || 'string'"
            :options="ITEM_TYPE_OPTIONS"
            size="small"
            @update:model-value="onItemTypeChange(index, String($event))"
          />
        </div>
        <label class="flex shrink-0 items-center gap-1 text-xs text-[var(--ec-fg-muted)]">
          <input
            type="checkbox"
            :checked="param.isRequired"
            @change="patchAt(index, { isRequired: ($event.target as HTMLInputElement).checked })"
          />
          必填
        </label>
        <button
          type="button"
          class="ml-auto shrink-0 rounded-md px-1.5 text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
          @click="removeParam(index)"
        >
          删除
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div class="min-w-[140px] flex-1">
          <UiField
            :model-value="param.description"
            placeholder="给模型看的参数说明"
            @update:model-value="patchAt(index, { description: $event })"
          />
        </div>
        <div v-if="ENUMABLE.includes(param.paramType as ParamType)" class="min-w-[140px] flex-1">
          <UiField
            :model-value="param.enumValue"
            placeholder='可选枚举，JSON 数组：["a","b"]'
            @update:model-value="patchAt(index, { enumValue: $event })"
          />
        </div>
        <div class="min-w-[120px] flex-1">
          <UiField
            :model-value="param.defaultValue"
            placeholder="默认值（可选）"
            @update:model-value="patchAt(index, { defaultValue: $event })"
          />
        </div>
      </div>

      <div
        v-if="willAllowChildren(param.paramType, param.itemType) && depth < maxDepth"
        class="ml-1 flex flex-col items-start gap-1.5 border-l border-dashed border-[var(--ec-border)] pl-3"
      >
        <ParamsEditor
          :model-value="param.children ?? []"
          :depth="depth + 1"
          :max-depth="maxDepth"
          class="w-full"
          @update:model-value="setChildren(index, $event)"
        />
        <button
          type="button"
          class="rounded-md px-1 text-xs text-[var(--ec-accent)] hover:underline"
          @click="addChild(index)"
        >
          ＋ 子字段
        </button>
      </div>
    </div>

    <button
      type="button"
      class="self-start rounded-md border border-[var(--ec-border)] px-2 py-1 text-xs text-[var(--ec-accent)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)]"
      @click="addParam"
    >
      ＋ 添加参数
    </button>
    <p v-if="modelValue.length === 0 && depth === 0" class="text-xs text-[var(--ec-fg-muted)]">
      无参数工具（不接收模型入参）也可以直接保存。
    </p>
  </div>
</template>
