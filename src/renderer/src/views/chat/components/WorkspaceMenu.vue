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
  /** 用户自定义的目录名称，key 为目录路径 */
  workspaceNames?: Record<string, string>
}>()

const emit = defineEmits<{
  change: [path: string]
  clear: []
  create: []
}>()

/** 下拉里的特殊动作项，避免和真实路径冲突。 */
const CREATE_VALUE = '__ec-create-workspace__'

function label(path: string): string {
  return folderLabel(path, (props.workspaceNames || {})[path] || '')
}

const options = computed<SelectOption[]>(() => {
  const current = (props.workspace || '').trim()
  const paths: string[] = []
  const push = (path: string): void => {
    if (!path || paths.includes(path)) return
    paths.push(path)
  }
  // 空间下的项目优先列出，其次是会话里出现过但未登记的目录。
  for (const path of props.directories || []) push((path || '').trim())
  push(current)
  for (const path of props.recentWorkspaces) push((path || '').trim())
  return [
    ...paths.map((path) => ({ label: label(path), value: path, title: path })),
    {
      label: '选择其他文件夹…',
      value: CREATE_VALUE,
      divided: true
    }
  ]
})

/** 没有项目目录时留空，由占位文案提示「新项目」。 */
const selected = computed(() => (props.workspace || '').trim())

function onSelect(value: string | number): void {
  if (value === CREATE_VALUE) {
    emit('create')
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
      placeholder="新项目"
      @update:model-value="onSelect"
    />
  </div>
</template>
