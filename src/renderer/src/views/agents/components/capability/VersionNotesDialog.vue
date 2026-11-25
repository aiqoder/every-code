<script setup lang="ts">
import { computed } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import type { StoreItem, StoreVersion } from '@shared/capability'
import { parseNotes, formatBytes, shortDate } from '../../capabilityUi'

/**
 * 版本更新说明：商店里的「更新说明」和「更新前确认」共用这一个弹窗。
 * 说明由服务端随版本冻结下发，客户端只读，不做详情页。
 */

const props = withDefaults(
  defineProps<{
    show: boolean
    item?: StoreItem | null
    version?: StoreVersion | null
    installedVersion?: string
    confirmable?: boolean
    busy?: boolean
  }>(),
  {
    item: null,
    version: null,
    installedVersion: '',
    confirmable: false,
    busy: false
  }
)

const emit = defineEmits<{
  'update:show': [value: boolean]
  confirm: []
}>()

const groups = computed(() => parseNotes(props.version?.notes || ''))
const title = computed(() =>
  props.item ? `${props.item.name} ${props.version?.version || ''} 更新说明` : '更新说明'
)
const hasVersion = computed(() => !!props.version)
</script>

<template>
  <UiDialog :show="show" :title="title" width="560px" @update:show="emit('update:show', $event)">
    <div v-if="hasVersion" class="space-y-4 text-sm">
      <div class="flex flex-wrap items-center gap-2 font-mono text-xs">
        <span v-if="installedVersion" class="text-[var(--ec-fg-muted)] line-through">{{
          installedVersion
        }}</span>
        <span v-if="installedVersion" class="text-[var(--ec-fg-muted)]">→</span>
        <span class="text-[var(--ec-accent)]">{{ version?.version }}</span>
        <span class="ml-1 font-sans text-[var(--ec-fg-muted)]">
          · {{ formatBytes(version?.size || 0) }}
          <template v-if="version?.publishedAt">
            · {{ shortDate(version.publishedAt) }} 发布</template
          >
        </span>
      </div>

      <p class="text-xs leading-5 text-[var(--ec-fg-muted)]">
        说明由服务端
        <span class="font-mono">store_item_versions.notes</span> 随版本下发，发布后不可修改。
      </p>

      <div v-if="groups.length" class="space-y-3">
        <div v-for="(group, index) in groups" :key="`${group.title}-${index}`" class="space-y-1">
          <h4 v-if="group.title" class="text-sm font-semibold">{{ group.title }}</h4>
          <ul v-if="group.items.length" class="space-y-1 pl-4">
            <li
              v-for="(line, i) in group.items"
              :key="i"
              class="list-disc text-xs leading-6 text-[var(--ec-fg-muted)]"
            >
              {{ line }}
            </li>
          </ul>
        </div>
      </div>
      <p v-else class="text-sm text-[var(--ec-fg-muted)]">这个版本没有填写更新说明。</p>

      <p class="text-xs leading-5 text-[var(--ec-fg-muted)]">
        更新只替换 <span class="font-mono">packages/&lt;id&gt;/&lt;version&gt;</span>，
        绑定与用户配置留在 <span class="font-mono">agents/&lt;id&gt;/</span> 不动。
      </p>
    </div>
    <p v-else class="text-sm text-[var(--ec-fg-muted)]">这个版本没有更新说明。</p>

    <template #footer>
      <UiButton @click="emit('update:show', false)">关闭</UiButton>
      <UiButton v-if="confirmable" type="primary" :loading="busy" @click="emit('confirm')">
        更新到 {{ version?.version }}
      </UiButton>
    </template>
  </UiDialog>
</template>
