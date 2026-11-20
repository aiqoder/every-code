<script setup lang="ts">
import { computed } from 'vue'
import {
  DEFAULT_WORKSPACE_ICON,
  normalizeWorkspaceIcon,
  type WorkspaceIconKey
} from '@/lib/workspaceIcon'

/**
 * 工作空间图标：独立组件，统一 16×16 线性 SVG，颜色跟随 currentColor。
 * icon 可以传标识，也可以传旧版本的 emoji，未知值回落到默认文件夹。
 */
const props = withDefaults(defineProps<{ icon?: string | null }>(), { icon: '' })

const ICON_PATHS: Record<WorkspaceIconKey, string[]> = {
  folder: [
    'M2.2 4.6c0-.6.5-1.1 1.1-1.1h2.2l1.1 1.2h6.1c.6 0 1.1.5 1.1 1.1v5.6c0 .6-.5 1.1-1.1 1.1H3.3c-.6 0-1.1-.5-1.1-1.1V4.6Z'
  ],
  code: ['M5.8 5.6 3.4 8l2.4 2.4', 'M10.2 5.6 12.6 8l-2.4 2.4', 'M9.1 4.5 6.9 11.5'],
  rocket: [
    'M8 2.6c2.2 1.4 3.4 3.7 3.4 6.2v2.3H4.6v-2.3c0-2.5 1.2-4.8 3.4-6.2Z',
    'M9.1 7.8a1.1 1.1 0 1 0-2.2 0 1.1 1.1 0 0 0 2.2 0',
    'M4.6 9.6 3.3 11.4',
    'M11.4 9.6 12.7 11.4'
  ],
  bulb: [
    'M8 2.4a3.5 3.5 0 0 1 2.1 6.3c-.4.3-.7.8-.8 1.3H6.7c-.1-.5-.4-1-.8-1.3A3.5 3.5 0 0 1 8 2.4Z',
    'M6.8 11.8h2.4',
    'M7.3 13.4h1.4'
  ],
  palette: [
    'M8 2.8a5.2 5.2 0 1 0 0 10.4 5.2 5.2 0 0 0 0-10.4',
    'M5.5 7.2h.01',
    'M7.6 5.4h.01',
    'M10.1 7.4h.01'
  ],
  book: [
    'M8 5.1c0-.7-.6-1.2-1.3-1.2H4v8.3h2.7c.7 0 1.3.5 1.3 1.2',
    'M8 5.1c0-.7.6-1.2 1.3-1.2H12v8.3h-2.7c-.7 0-1.3.5-1.3 1.2'
  ],
  flask: [
    'M6.4 2.6h3.2',
    'M6.9 2.8v3.3L4.6 10.9c-.7 1.1.1 2.5 1.4 2.5h4c1.3 0 2.1-1.4 1.4-2.5L9.1 6.1V2.8',
    'M6.1 9.9h3.8'
  ],
  sprout: [
    'M8 13.4V8.6',
    'M8 8.6c0-2.2 1.8-4 4-4 0 2.2-1.8 4-4 4Z',
    'M8 10.4c0-1.8-1.5-3.3-3.3-3.3 0 1.8 1.5 3.3 3.3 3.3Z'
  ],
  target: [
    'M8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8',
    'M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6',
    'M8 7.9h.01'
  ],
  home: [
    'M3 7.4 8 3.2l5 4.2',
    'M4.4 6.8V12c0 .4.3.7.7.7h5.8c.4 0 .7-.3.7-.7V6.8',
    'M6.9 12.7v-2.6h2.2v2.6'
  ],
  sliders: [
    'M3 5.2h10',
    'M3 8h10',
    'M3 10.8h10',
    'M4.8 5.2a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0',
    'M9 8a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0',
    'M5.6 10.8a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0'
  ],
  sparkle: [
    'M9.8 3.2l.6 1.8 1.8.6-1.8.6-.6 1.8-.6-1.8-1.8-.6 1.8-.6.6-1.8Z',
    'M5 8.6l.4 1.2 1.2.4-1.2.4-.4 1.2-.4-1.2-1.2-.4 1.2-.4.4-1.2Z'
  ]
}

const paths = computed(
  () => ICON_PATHS[normalizeWorkspaceIcon(props.icon)] ?? ICON_PATHS[DEFAULT_WORKSPACE_ICON]
)
</script>

<template>
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      v-for="(path, index) in paths"
      :key="index"
      :d="path"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
