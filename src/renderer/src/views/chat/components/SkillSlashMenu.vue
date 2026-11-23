<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SlashMenuItem } from '../skillSlash'

const props = defineProps<{
  items: SlashMenuItem[]
  active: number
  /** 当前智能体绑定的技能总数：用于区分“没绑定”和“过滤没命中”。 */
  skillTotal?: number
}>()

const emit = defineEmits<{
  pick: [index: number]
  hover: [index: number]
}>()

const listRef = ref<HTMLElement | null>(null)

/**
 * 菜单分两段：快捷功能（固定条目，选中后跳页面）在上，技能在下。
 * active 是整张菜单的下标，第二段要按快捷功能数量整体后移。
 */
const actions = computed(() => props.items.filter((item) => item.kind === 'action'))
const skills = computed(() => props.items.filter((item) => item.kind === 'skill'))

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
  <div class="slash-menu" role="listbox" aria-label="选择快捷功能或技能" @mousedown.prevent>
    <div class="slash-head">
      <span>快捷功能 · 技能</span>
      <span class="slash-hint">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
    </div>
    <div ref="listRef" class="slash-list">
      <template v-if="actions.length">
        <p class="slash-group">快捷功能</p>
        <button
          v-for="(item, index) in actions"
          :key="`action-${item.name}`"
          type="button"
          role="option"
          class="slash-item"
          :class="{ active: index === active }"
          :data-active="index === active"
          :aria-selected="index === active"
          :title="item.description"
          @click="emit('pick', index)"
          @mouseenter="emit('hover', index)"
        >
          <span class="slash-name">/{{ item.name }}</span>
          <span class="slash-desc">{{ item.description }}</span>
        </button>
      </template>
      <template v-if="skills.length">
        <p class="slash-group">技能</p>
        <button
          v-for="(item, index) in skills"
          :key="`skill-${item.name}`"
          type="button"
          role="option"
          class="slash-item"
          :class="{ active: actions.length + index === active }"
          :data-active="actions.length + index === active"
          :aria-selected="actions.length + index === active"
          :title="item.description || item.name"
          @click="emit('pick', actions.length + index)"
          @mouseenter="emit('hover', actions.length + index)"
        >
          <span class="slash-name">{{ item.name }}</span>
          <span class="slash-desc">{{ item.description }}</span>
        </button>
      </template>
      <!-- 有绑定但没命中过滤词：说明是搜索问题；完全没绑定：直接说明原因，避免菜单看起来像没功能 -->
      <template v-else>
        <p class="slash-group">技能</p>
        <p class="slash-empty">
          {{ (skillTotal || 0) > 0 ? '没有匹配的技能' : '当前智能体还没有绑定技能' }}
        </p>
      </template>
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

.slash-group {
  margin: 6px 0 2px;
  padding: 0 10px;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
}

.slash-group:first-child {
  margin-top: 0;
}

.slash-empty {
  margin: 0;
  padding: 7px 10px;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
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
