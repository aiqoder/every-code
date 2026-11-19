<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiField from '@/components/ui/UiField.vue'

const props = withDefaults(
  defineProps<{
    show: boolean
    /** 打开时的当前标题 */
    value?: string
    saving?: boolean
  }>(),
  { value: '', saving: false }
)

const emit = defineEmits<{
  'update:show': [value: boolean]
  confirm: [title: string]
}>()

const draft = ref('')

const canSave = computed(() => Boolean(draft.value.trim()) && !props.saving)

watch(
  () => props.show,
  (show) => {
    if (show) draft.value = props.value
  }
)
</script>

<template>
  <UiDialog
    :show="show"
    title="重命名对话"
    width="26rem"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="emit('update:show', $event)"
  >
    <form @submit.prevent="canSave && emit('confirm', draft.trim())">
      <UiField
        v-model="draft"
        :maxlength="80"
        placeholder="对话名称"
        aria-label="对话名称"
        autofocus
      />
    </form>
    <template #footer>
      <UiButton :disabled="saving" @click="emit('update:show', false)">取消</UiButton>
      <UiButton
        type="primary"
        :loading="saving"
        :disabled="!canSave"
        @click="emit('confirm', draft.trim())"
      >
        确定
      </UiButton>
    </template>
  </UiDialog>
</template>
