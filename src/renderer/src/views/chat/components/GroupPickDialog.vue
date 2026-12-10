<script setup lang="ts">
import { computed } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import FolderLineIcon from '@/components/icons/FolderLineIcon.vue'
import CheckIcon from '@/components/icons/CheckIcon.vue'

/** 移动/添加目录时选择分组：一次点击即选定，不再用下拉框。 */
const props = defineProps<{
  show: boolean
  title: string
  /** 目标目录，弹窗里用弱色显示，帮助确认在移动谁 */
  path: string
  /** 可选的其它分组 */
  groups: Array<{ id: number; name: string; count?: number }>
  /** 当前所在分组；null 表示未分组 */
  current: number | null
  /** 是否提供「未分组」这个目标 */
  allowUngrouped?: boolean
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  pick: [groupId: number | null]
}>()

const canUngroup = computed(() => props.allowUngrouped !== false)

function close(): void {
  emit('update:show', false)
}

function choose(groupId: number | null): void {
  emit('pick', groupId)
  close()
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="title"
    width="24rem"
    :mask-closable="true"
    @update:show="emit('update:show', $event)"
  >
    <div class="flex flex-col gap-3">
      <p class="truncate text-xs text-[var(--ec-fg-muted)]" :title="path">{{ path }}</p>
      <div class="flex max-h-72 flex-col gap-0.5 overflow-auto">
        <button
          v-for="group in groups"
          :key="group.id"
          type="button"
          class="flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-[var(--ec-fg)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          :class="current === group.id ? 'bg-[color-mix(in_srgb,var(--ec-accent)_10%,transparent)]' : ''"
          @click="choose(group.id)"
        >
          <FolderLineIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
          <span class="min-w-0 flex-1 truncate">{{ group.name || `分组 #${group.id}` }}</span>
          <span v-if="group.count" class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">
            {{ group.count }} 个项目
          </span>
          <CheckIcon v-if="current === group.id" class="h-3.5 w-3.5 shrink-0" />
        </button>
        <button
          v-if="canUngroup"
          type="button"
          class="flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-[var(--ec-fg)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          :class="current === null ? 'bg-[color-mix(in_srgb,var(--ec-accent)_10%,transparent)]' : ''"
          @click="choose(null)"
        >
          <FolderIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
          <span class="min-w-0 flex-1 truncate">未分组</span>
          <CheckIcon v-if="current === null" class="h-3.5 w-3.5 shrink-0" />
        </button>
      </div>
    </div>
    <template #footer>
      <UiButton @click="close">取消</UiButton>
    </template>
  </UiDialog>
</template>
