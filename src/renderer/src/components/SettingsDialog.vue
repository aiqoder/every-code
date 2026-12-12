<script setup lang="ts">
import { ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import GeneralPanel from '@/views/settings/GeneralPanel.vue'
import ModelsPanel from '@/views/settings/ModelsPanel.vue'

/**
 * 设置弹窗：侧栏底部的设置按钮打开，不再单独占一页。
 * 两个分区都常驻，切页签不丢滚动位置和编辑状态。
 */
const props = defineProps<{
  show: boolean
  /** 打开时默认落到哪个页签；聊天里的「配置自定义模型…」会传 models。 */
  initialTab?: 'general' | 'models'
}>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()

type TabId = 'general' | 'models'

const tabs = [
  { id: 'general' as const, label: '通用' },
  { id: 'models' as const, label: '模型' }
]

const tab = ref<TabId>('general')
/** 首次打开才挂载分区内容，避免启动时就拉模型列表。 */
const mounted = ref(false)

watch(
  () => props.show,
  (show) => {
    if (!show) return
    mounted.value = true
    // 每次打开都按调用方要求落页签：从输入框点「配置自定义模型…」进来要直达「模型」。
    if (props.initialTab) tab.value = props.initialTab
  },
  { immediate: true }
)
</script>

<template>
  <UiDialog :show="show" title="设置" width="980px" @update:show="emit('update:show', $event)">
    <!-- 页签紧跟标题，省掉正文顶部一整行 -->
    <template #head-extra>
      <div
        class="ml-1 flex shrink-0 items-center gap-0.5 rounded-lg bg-[var(--ec-canvas-inset)] p-0.5"
        role="tablist"
        aria-label="设置分区"
      >
        <button
          v-for="item in tabs"
          :key="item.id"
          type="button"
          role="tab"
          class="rounded-[7px] px-3 py-1 text-[13px] leading-5 transition-colors"
          :class="
            tab === item.id
              ? 'bg-[var(--ec-canvas-subtle)] font-semibold text-[var(--ec-accent)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
              : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          :aria-selected="tab === item.id"
          @click="tab = item.id"
        >
          {{ item.label }}
        </button>
      </div>
    </template>

    <div class="flex flex-col" style="height: min(64vh, 560px)">
      <div class="min-h-0 flex-1 overflow-hidden rounded-xl border border-[var(--ec-border)]">
        <template v-if="mounted">
          <GeneralPanel v-show="tab === 'general'" />
          <ModelsPanel v-show="tab === 'models'" />
        </template>
      </div>
    </div>
  </UiDialog>
</template>
