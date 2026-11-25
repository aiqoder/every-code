<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import UiButton from '@/components/ui/UiButton.vue'
import type { SelectOption } from '@/components/ui/types'
import type { QuickSendCategory, QuickSendItem } from '../quickSend'
import { QUICK_SEND_TEXT_MAX } from '../quickSend'

const props = defineProps<{
  show: boolean
  categories: QuickSendCategory[]
  /** null = 新建；有值 = 编辑这一条 */
  item: QuickSendItem | null
  /** 新建时默认落到哪个分类（通常是面板当前选中的分类） */
  defaultCategoryId: string
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  submit: [payload: { categoryId: string; text: string }]
}>()

const text = ref('')
const categoryId = ref('')

const categoryOptions = computed<SelectOption[]>(() =>
  props.categories.map((category) => ({ label: category.name, value: category.id }))
)

const textLength = ref(0)
const canSave = computed(() => text.value.trim().length > 0)

function syncLength(): void {
  textLength.value = text.value.length
}

watch(
  () => props.show,
  (show) => {
    if (!show) return
    text.value = props.item?.text ?? ''
    const fallback = props.categories.some((category) => category.id === props.defaultCategoryId)
      ? props.defaultCategoryId
      : props.categories[0]?.id || ''
    categoryId.value = props.item?.categoryId || fallback
    syncLength()
  }
)

function close(): void {
  emit('update:show', false)
}

function submit(): void {
  const value = text.value.trim()
  if (!value || !categoryId.value) return
  emit('submit', { categoryId: categoryId.value, text: value })
  close()
}

function onTextInput(value: string): void {
  text.value = value
  syncLength()
}

function onKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    submit()
  }
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="item ? '编辑快捷语' : '新建快捷语'"
    width="440px"
    @update:show="emit('update:show', $event)"
  >
    <div class="qs-form">
      <label class="qs-field">
        <span class="qs-label">分类</span>
        <UiSelect v-model="categoryId" :options="categoryOptions" placeholder="选择分类" />
      </label>

      <label class="qs-field">
        <span class="qs-label">
          <span>话术内容</span>
          <span class="qs-counter">{{ textLength }} / {{ QUICK_SEND_TEXT_MAX }}</span>
        </span>
        <UiTextarea
          :model-value="text"
          :rows="5"
          :maxlength="QUICK_SEND_TEXT_MAX"
          placeholder="例如：帮我实现一个新功能：&#10;1. …&#10;验收标准：…"
          autofocus
          @update:model-value="onTextInput"
          @keydown="onKeydown"
        />
      </label>
      <p class="qs-tip">支持多行，发送时按原样保留换行；留空不会保存。</p>
    </div>

    <template #footer>
      <UiButton @click="close">取消</UiButton>
      <UiButton type="primary" :disabled="!canSave" @click="submit">保存</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.qs-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.qs-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.qs-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--text-muted);
  font-size: var(--ec-text-meta);
}

.qs-counter {
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
}

.qs-tip {
  margin: 0;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
}
</style>
