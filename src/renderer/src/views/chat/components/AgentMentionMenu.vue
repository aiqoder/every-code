<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { MentionAgent } from '../agentMention'
import AgentIcon from '@/components/icons/AgentIcon.vue'

/**
 * 输入框「@」召唤菜单：列本机可用智能体（排除当前会话自己的主智能体）。
 * 交互与「/」技能菜单一致：↑↓ 选择、Enter 确认、Esc 关闭。
 */
const props = defineProps<{
  items: MentionAgent[]
  active: number
  /** 可召唤的智能体总数：用来区分「没有智能体」和「过滤没命中」。 */
  total?: number
}>()

const emit = defineEmits<{
  pick: [index: number]
  hover: [index: number]
}>()

const listRef = ref<HTMLElement | null>(null)

const hasAgents = computed(() => (props.total || 0) > 0)

watch(
  () => props.active,
  () => {
    listRef.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }
)
</script>

<template>
  <!-- mousedown 拦截默认行为，点选时输入框不失焦 -->
  <div class="mention-menu" role="listbox" aria-label="召唤智能体" @mousedown.prevent>
    <div class="mention-head">
      <span>召唤智能体做事</span>
      <span class="mention-hint">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
    </div>
    <div ref="listRef" class="mention-list">
      <button
        v-for="(item, index) in items"
        :key="item.agentId"
        type="button"
        role="option"
        class="mention-item"
        :class="{ active: index === active }"
        :data-active="index === active"
        :aria-selected="index === active"
        :title="item.description || item.name"
        @click="emit('pick', index)"
        @mouseenter="emit('hover', index)"
      >
        <span class="mention-avatar">
          <img v-if="item.avatar" :src="item.avatar" :alt="item.name" />
          <AgentIcon v-else class="h-3.5 w-3.5" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="mention-name">@{{ item.name }}</span>
          <span v-if="item.description" class="mention-desc">{{ item.description }}</span>
        </span>
      </button>
      <p v-if="!items.length" class="mention-empty">
        {{ hasAgents ? '没有匹配的智能体' : '还没有其它可召唤的智能体' }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.mention-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 30;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
}

.mention-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px 4px;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
}

.mention-hint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mention-list {
  max-height: 260px;
  overflow: auto;
  padding: 4px;
}

.mention-empty {
  margin: 0;
  padding: 7px 10px;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
}

.mention-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-body);
  text-align: left;
  cursor: pointer;
}

.mention-item.active {
  background: var(--surface-hover);
}

.mention-avatar {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-hover);
  color: var(--text-dim);
}

.mention-avatar img {
  width: 20px;
  height: 20px;
  object-fit: cover;
}

.mention-name {
  flex-shrink: 0;
  font-weight: 600;
}

.mention-desc {
  display: block;
  overflow: hidden;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
