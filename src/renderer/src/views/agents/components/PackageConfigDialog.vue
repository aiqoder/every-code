<script setup lang="ts">
import { computed } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import type { InstalledAgentPackage } from '@shared/local'
import PackageConfigPanel from './PackageConfigPanel.vue'

/**
 * 包自带配置界面的弹窗外壳。
 * 沿用旧版交互：点「保存」由包自己收集字段并 setEnv，点「关闭」或包内 ecpkg.close() 收起弹窗。
 */

const props = defineProps<{
  show: boolean
  pkg: InstalledAgentPackage | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  changed: [values: Record<string, string>]
}>()

const title = computed(() => (props.pkg ? `配置「${props.pkg.name}」` : '配置'))

function onShow(value: boolean): void {
  emit('update:show', value)
}
</script>

<template>
  <UiDialog
    :show="props.show"
    :title="title"
    width="760px"
    :mask-closable="false"
    @update:show="onShow"
  >
    <PackageConfigPanel
      v-if="props.show && props.pkg"
      :pkg="props.pkg"
      @changed="emit('changed', $event)"
      @close="emit('update:show', false)"
    />
  </UiDialog>
</template>
