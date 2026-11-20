<script setup lang="ts">
import { computed } from 'vue'
import UiField from '@/components/ui/UiField.vue'
import type { LibraryHttpConfig } from '@/api/library'

/** HTTP 端点编辑：URL + 请求头。model 为 null 时按空配置处理。 */

const props = defineProps<{
  modelValue: LibraryHttpConfig | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: LibraryHttpConfig]
}>()

const url = computed(() => props.modelValue?.url ?? '')
const headers = computed(() => props.modelValue?.headers ?? [])

function patch(changes: Partial<LibraryHttpConfig>): void {
  emit('update:modelValue', {
    url: url.value,
    headers: headers.value,
    ...changes
  })
}

function patchHeader(index: number, changes: Partial<{ key: string; value: string }>): void {
  patch({
    headers: headers.value.map((item, i) => (i === index ? { ...item, ...changes } : item))
  })
}

function addHeader(): void {
  patch({ headers: [...headers.value, { key: '', value: '' }] })
}

function removeHeader(index: number): void {
  patch({ headers: headers.value.filter((_, i) => i !== index) })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <label class="text-xs text-[var(--ec-fg-muted)]">URL（服务端 POST 到这里）</label>
    <UiField
      :model-value="url"
      placeholder="https://example.com/api/tool"
      type="url"
      @update:model-value="patch({ url: $event })"
    />
    <label class="mt-1 text-xs text-[var(--ec-fg-muted)]">请求头（可选）</label>
    <div v-for="(header, index) in headers" :key="index" class="flex items-center gap-2">
      <div class="w-40 shrink-0">
        <UiField
          :model-value="header.key"
          placeholder="Header 名"
          @update:model-value="patchHeader(index, { key: $event })"
        />
      </div>
      <div class="min-w-0 flex-1">
        <UiField
          :model-value="header.value"
          placeholder="值"
          @update:model-value="patchHeader(index, { value: $event })"
        />
      </div>
      <button
        type="button"
        class="shrink-0 rounded-md px-1.5 text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
        aria-label="删除请求头"
        @click="removeHeader(index)"
      >
        删除
      </button>
    </div>
    <button
      type="button"
      class="self-start rounded-md px-1 text-xs text-[var(--ec-accent)] hover:underline"
      @click="addHeader"
    >
      ＋ 添加请求头
    </button>
  </div>
</template>
