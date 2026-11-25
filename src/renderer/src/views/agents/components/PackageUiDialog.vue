<script setup lang="ts">
import { computed } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import type { LoopPackage } from '@shared/loop'
import PackageUiPanel from './PackageUiPanel.vue'

/**
 * 应用配置界面的弹窗外壳（老页面仍在用）。
 * 配置页已经改成把 PackageUiPanel 直接铺在「用户设置」下面，不再弹窗。
 */

const props = defineProps<{
  show: boolean
  pkg: LoopPackage | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  changed: [pkg: LoopPackage]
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
    <PackageUiPanel
      v-if="props.show && props.pkg"
      :pkg="props.pkg"
      close-label="关闭"
      @changed="emit('changed', $event)"
      @close="emit('update:show', false)"
    />
  </UiDialog>
</template>
