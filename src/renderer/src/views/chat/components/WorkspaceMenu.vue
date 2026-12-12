<script setup lang="ts">
import { computed } from 'vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { SelectOption } from '@/components/ui/types'
import { folderLabel } from '@/lib/workspaceLabel'

const props = defineProps<{
  /** 当前项目目录路径 */
  workspace: string
  /** 可切换的项目目录（侧栏里能看到的全部项目） */
  directories?: string[]
  /** 用户自定义的项目名称，key 为目录路径 */
  workspaceNames?: Record<string, string>
}>()

const emit = defineEmits<{
  change: [path: string]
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
  // 侧栏里的项目优先；当前目录可能还没登记，补一条保证能显示选中态。
  for (const path of props.directories || []) push((path || '').trim())
  push(current)
  return [
    // 不把「新建项目…」算进搜索阈值：它跟随列表末尾，不该影响项目多不多。
    ...paths.map((path) => ({ label: label(path), value: path, title: path })),
    {
      label: '新建项目…',
      value: CREATE_VALUE,
      divided: true,
      pinned: true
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
  <div class="min-w-0 max-w-full">
    <UiSelect
      variant="ghost"
      size="medium"
      :model-value="selected"
      :options="options"
      searchable
      search-placeholder="搜索项目 / 拼音"
      placeholder="选择项目"
      @update:model-value="onSelect"
    />
  </div>
</template>
