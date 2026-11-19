<script setup lang="ts">
import { computed } from 'vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { SelectOption } from '@/components/ui/types'
import { folderLabel } from '@/lib/workspaceLabel'

const props = defineProps<{
  /** 当前工作目录路径 */
  workspace: string
  /** 当前空间下的全部目录 */
  directories?: string[]
  /** 会话中出现过的其他目录 */
  recentWorkspaces: string[]
  /** 系统默认目录，显示为「默认目录」 */
  defaultWorkspace?: string
  /** 用户自定义的目录名称，key 为目录路径 */
  workspaceNames?: Record<string, string>
}>()

const emit = defineEmits<{
  change: [path: string]
  clear: []
  create: []
}>()

/** 下拉里两个特殊动作项，避免和真实路径冲突。 */
const DEFAULT_VALUE = '__ec-default-workspace__'
const CREATE_VALUE = '__ec-create-workspace__'

function label(path: string): string {
  return folderLabel(path, props.defaultWorkspace || '', (props.workspaceNames || {})[path] || '')
}

const options = computed<SelectOption[]>(() => {
  const fallback = (props.defaultWorkspace || '').trim()
  const current = (props.workspace || '').trim()
  const paths: string[] = []
  const push = (path: string): void => {
    if (!path || path === fallback || paths.includes(path)) return
    paths.push(path)
  }
  // 空间下的目录优先列出，其次是会话里出现过但未登记的目录。
  for (const path of props.directories || []) push((path || '').trim())
  push(current)
  for (const path of props.recentWorkspaces) push((path || '').trim())
  return [
    { label: '默认目录', value: DEFAULT_VALUE, title: fallback },
    ...paths.map((path) => ({ label: label(path), value: path, title: path })),
    {
      label: '选择其他目录…',
      value: CREATE_VALUE,
      divided: true
    }
  ]
})

/** 空目录等同默认目录，下拉里统一显示为「默认目录」。 */
const selected = computed(() => {
  const value = (props.workspace || '').trim()
  const fallback = (props.defaultWorkspace || '').trim()
  return !value || value === fallback ? DEFAULT_VALUE : value
})

function onSelect(value: string | number): void {
  if (value === CREATE_VALUE) {
    emit('create')
    return
  }
  if (value === DEFAULT_VALUE) {
    emit('clear')
    return
  }
  emit('change', String(value))
}
</script>

<template>
  <div class="min-w-0 max-w-48 shrink">
    <UiSelect
      variant="ghost"
      size="medium"
      :model-value="selected"
      :options="options"
      placeholder="工作目录"
      @update:model-value="onSelect"
    />
  </div>
</template>
