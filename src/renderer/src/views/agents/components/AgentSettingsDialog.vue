<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import type { InstalledAgentPackage } from '@shared/local'
import AgentConfigView from '../AgentConfigView.vue'
import PackageConfigPanel from './PackageConfigPanel.vue'

/**
 * 智能体设置弹窗：一个入口两页。
 * - 用户设置：安装包自带的 ui/index.html（没有包或包没带界面时给一句说明）
 * - 智能体配置：名称、提示词、工具/技能绑定，直接复用配置页主体
 */

const props = defineProps<{
  show: boolean
  agent: { id: number; agentId: string; name: string } | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  saved: []
}>()

type TabKey = 'user' | 'agent'

const tab = ref<TabKey>('agent')
const pkg = ref<InstalledAgentPackage | null>(null)
const loadingPkg = ref(false)

const hasUserTab = computed(() => !!pkg.value?.hasUi)

watch(
  () => [props.show, props.agent?.id] as const,
  async ([show]) => {
    if (!show || !props.agent) return
    pkg.value = null
    loadingPkg.value = true
    try {
      pkg.value = (await window.api?.local?.packageGet(props.agent.agentId)) || null
    } catch {
      pkg.value = null
    } finally {
      loadingPkg.value = false
    }
    // 带了配置界面的包，先落在用户设置上；用户自建智能体直接看配置。
    tab.value = pkg.value?.hasUi ? 'user' : 'agent'
  },
  { immediate: true }
)

function onShow(value: boolean): void {
  emit('update:show', value)
}

function switchTab(key: TabKey): void {
  if (key === 'user' && !hasUserTab.value) return
  tab.value = key
}
</script>

<template>
  <UiDialog
    :show="props.show"
    :title="props.agent ? `设置「${props.agent.name}」` : '智能体设置'"
    width="980px"
    :mask-closable="false"
    @update:show="onShow"
  >
    <div v-if="props.show && props.agent" class="flex h-[68vh] min-h-0 flex-col">
      <div class="flex shrink-0 items-center gap-1 border-b border-[var(--ec-border)] px-4">
        <button
          v-for="item in [
            { key: 'user' as const, label: '用户设置' },
            { key: 'agent' as const, label: '智能体配置' }
          ]"
          :key="item.key"
          type="button"
          class="-mb-px h-9 border-b-2 px-3 text-xs transition-colors disabled:opacity-40"
          :class="
            tab === item.key
              ? 'border-[var(--ec-accent)] text-[var(--ec-fg)]'
              : 'border-transparent text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
          "
          :disabled="item.key === 'user' && !hasUserTab"
          :title="item.key === 'user' && !hasUserTab ? '这个智能体没有自带配置界面' : undefined"
          @click="switchTab(item.key)"
        >
          {{ item.label }}
        </button>
      </div>

      <!-- 两个页都保持挂载：来回切换不会丢掉填了一半的内容。 -->
      <div v-show="tab === 'user'" class="h-full min-h-0">
        <PackageConfigPanel
          v-if="hasUserTab"
          :pkg="pkg"
          fill
          @changed="emit('saved')"
          @close="emit('update:show', false)"
        />
        <p v-else class="px-4 py-10 text-center text-xs text-[var(--ec-fg-muted)]">
          {{ loadingPkg ? '正在读取…' : '这个智能体不是从安装包来的，没有自带的配置界面。' }}
        </p>
      </div>

      <div v-show="tab === 'agent'" class="h-full min-h-0">
        <AgentConfigView :agent-id="props.agent.id" embedded @saved="emit('saved')" />
      </div>
    </div>
  </UiDialog>
</template>
