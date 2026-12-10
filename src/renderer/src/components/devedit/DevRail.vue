<script setup lang="ts">
import CodeIcon from '@/components/icons/CodeIcon.vue'
import GitBranchIcon from '@/components/icons/GitBranchIcon.vue'

/**
 * 浮窗最左侧的竖向图标导航：代码 / Git。
 * 只给图标，名称和快捷键放 title。
 * 进程管理器是全局浮窗，不在这里。
 */
defineProps<{ view: 'editor' | 'git' }>()

const emit = defineEmits<{ 'update:view': [value: 'editor' | 'git'] }>()

const items = [
  { key: 'editor' as const, title: '代码编辑器（⌘P 搜文件）' },
  { key: 'git' as const, title: 'Git 源代码管理' }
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
      <CodeIcon v-if="item.key === 'editor'" width="15" height="15" />
      <GitBranchIcon v-else width="15" height="15" />
    </button>
  </nav>
</template>
