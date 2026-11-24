<script setup lang="ts">
import { computed } from 'vue'

/**
 * 浮窗最左侧的竖向图标导航：代码 / Git / 待办。
 * 只给图标，名称和快捷键放 title；待办上带逾期+今日到期角标。
 * 进程管理器是全局浮窗，不在这里。
 */
const props = defineProps<{
  view: 'editor' | 'git' | 'todo'
  badge?: number
}>()

const emit = defineEmits<{ 'update:view': [value: 'editor' | 'git' | 'todo'] }>()

const badgeText = computed(() => {
  const count = props.badge || 0
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
})

const items = [
  { key: 'editor' as const, title: '代码编辑器（⌘P 搜文件）' },
  { key: 'git' as const, title: 'Git 源代码管理' },
  { key: 'todo' as const, title: '待办（⌘⇧T）' }
]
</script>

<template>
  <nav
    class="flex w-11 shrink-0 flex-col items-center gap-2 border-r border-[var(--ec-border)] bg-[var(--ec-canvas)] py-2"
    aria-label="视图切换"
  >
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors"
      :class="
        view === item.key
          ? 'bg-[color-mix(in_srgb,var(--ec-accent)_16%,transparent)] text-[var(--ec-accent)]'
          : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]'
      "
      :title="item.title"
      :aria-current="view === item.key ? 'page' : undefined"
      @click="emit('update:view', item.key)"
    >
      <svg
        v-if="item.key === 'editor'"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path d="M8 6l-6 6 6 6M16 6l6 6-6 6" />
      </svg>
      <svg
        v-else-if="item.key === 'git'"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <circle cx="6" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="9" r="3" />
        <path d="M6 9v6M18 12a6 6 0 0 1-6 6H9" />
      </svg>
      <svg
        v-else-if="item.key === 'todo'"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <path d="M8.5 12.5l2.5 2.5 4.5-5" />
      </svg>
      <svg
        v-else
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M7 9l2.5 2.5L7 14M12 15h4" />
      </svg>
      <span
        v-if="item.key === 'todo' && badgeText"
        class="absolute -right-1 -top-1 min-w-[16px] rounded-full bg-[var(--ec-danger)] px-1 py-[1px] text-center text-[10px] font-semibold leading-none text-white"
        :title="`${badge} 条待办需要关注`"
      >
        {{ badgeText }}
      </span>
    </button>
  </nav>
</template>
