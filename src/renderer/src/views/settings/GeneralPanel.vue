<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import ThemeSwitch from '@/components/ThemeSwitch.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { SelectOption } from '@/components/ui/types'
import { listServerAgents, type AgentItem } from '@/api/catalog'
import { readCommitAgentId, resolveCommitAgentId, saveCommitAgentId } from '@/lib/commitAgent'

const agents = ref<AgentItem[]>([])
const commitAgentId = ref(readCommitAgentId())

const agentOptions = computed<SelectOption[]>(() =>
  agents.value.map((item) => ({ value: item.agentId, label: item.name || item.agentId }))
)

watch(commitAgentId, (value) => saveCommitAgentId(String(value || '')))

onMounted(async () => {
  agents.value = await listServerAgents().catch(() => [])
  // 没手动选过时跟随「默认智能体」，再没有就取服务端列表第一项。
  if (!commitAgentId.value) commitAgentId.value = resolveCommitAgentId(agents.value)
})
</script>

<template>
  <div class="h-full min-h-0 overflow-auto px-8 py-6">
    <div
      class="flex max-w-xl items-center justify-between gap-4 rounded-md border border-[var(--ec-border)] ec-skin-raised px-4 py-3"
    >
      <span class="text-sm">外观</span>
      <ThemeSwitch />
    </div>

    <section
      class="mt-3 max-w-xl rounded-md border border-[var(--ec-border)] ec-skin-raised px-4 py-3"
    >
      <p class="text-sm">提交说明智能体</p>
      <p class="mt-1 text-xs leading-5 text-[var(--ec-fg-muted)]">
        提交框的生成按钮用它写 commit
        message。提示词与工具在服务端智能体定义里维护，这里只选择由哪个智能体负责。
      </p>
      <div class="mt-3 flex flex-wrap items-center gap-3">
        <!-- UiSelect 自身是 width:100%，宽度由外层容器决定，别在组件上加 w-* -->
        <div class="w-[240px] max-w-full shrink-0">
          <UiSelect
            v-model="commitAgentId"
            :options="agentOptions"
            placeholder="选择智能体"
            clearable
            @clear="commitAgentId = ''"
          />
        </div>
        <span
          v-if="agentOptions.length && !commitAgentId"
          class="text-xs text-[var(--ec-attention,#f5a524)]"
        >
          未选择时生成按钮不可用
        </span>
      </div>
      <p v-if="!agentOptions.length" class="mt-2 text-xs text-[var(--ec-fg-muted)]">
        还没有可用的智能体，请先在「能力中心」新建一个智能体。
      </p>
    </section>
  </div>
</template>
