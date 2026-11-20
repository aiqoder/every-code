<script setup lang="ts">
import { ref, watch } from 'vue'
import type { SkillOption } from '../skillSlash'

const props = defineProps<{
  items: SkillOption[]
  active: number
}>()

const emit = defineEmits<{
  pick: [index: number]
  hover: [index: number]
}>()

const listRef = ref<HTMLElement | null>(null)

/** 键盘上下移动时让高亮项保持可见。 */
watch(
  () => props.active,
  () => {
    listRef.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }
)
</script>

<template>
  <!-- mousedown 拦截默认行为，点选时输入框不失焦 -->
  <div class="slash-menu" role="listbox" aria-label="选择技能" @mousedown.prevent>
    <div class="slash-head">
      <span>技能</span>
      <span class="slash-hint">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
    </div>
    <div ref="listRef" class="slash-list">
      <button
        v-for="(item, index) in items"
        :key="item.name"
        type="button"
        role="option"
        class="slash-item"
        :class="{ active: index === active }"
        :data-active="index === active"
        :aria-selected="index === active"
        :title="item.description || item.name"
        @click="emit('pick', index)"
        @mouseenter="emit('hover', index)"
      >
        <span class="slash-name">{{ item.name }}</span>
        <span class="slash-desc">{{ item.description }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.slash-menu {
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

.slash-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px 4px;
  font-size: var(--ec-text-meta);
  color: var(--text-dim);
}

.slash-hint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.slash-list {
  max-height: 280px;
  overflow: auto;
  padding: 4px;
}

.slash-item {
  display: flex;
  align-items: baseline;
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

.slash-item.active {
  background: var(--surface-hover);
}

.slash-name {
  flex-shrink: 0;
  font-weight: 600;
}

.slash-desc {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
}
</style>
