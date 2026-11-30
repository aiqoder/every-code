<script setup lang="ts">
import { computed, type Component } from 'vue'
import {
  DEFAULT_WORKSPACE_ICON,
  normalizeWorkspaceIcon,
  type WorkspaceIconKey
} from '@/lib/workspaceIcon'
import FolderSpaceIcon from '@/components/icons/workspace/FolderSpaceIcon.vue'
import CodeSpaceIcon from '@/components/icons/workspace/CodeSpaceIcon.vue'
import RocketSpaceIcon from '@/components/icons/workspace/RocketSpaceIcon.vue'
import BulbSpaceIcon from '@/components/icons/workspace/BulbSpaceIcon.vue'
import PaletteSpaceIcon from '@/components/icons/workspace/PaletteSpaceIcon.vue'
import BookSpaceIcon from '@/components/icons/workspace/BookSpaceIcon.vue'
import FlaskSpaceIcon from '@/components/icons/workspace/FlaskSpaceIcon.vue'
import SproutSpaceIcon from '@/components/icons/workspace/SproutSpaceIcon.vue'
import TargetSpaceIcon from '@/components/icons/workspace/TargetSpaceIcon.vue'
import HomeSpaceIcon from '@/components/icons/workspace/HomeSpaceIcon.vue'
import SlidersSpaceIcon from '@/components/icons/workspace/SlidersSpaceIcon.vue'
import SparkleSpaceIcon from '@/components/icons/workspace/SparkleSpaceIcon.vue'

/**
 * 工作空间图标：把标识映射到对应的单图标组件，统一 16×16 线性 SVG，颜色跟随 currentColor。
 * icon 可以传标识，也可以传旧版本的 emoji，未知值回落到默认文件夹。
 */
const props = withDefaults(defineProps<{ icon?: string | null }>(), { icon: '' })

const GLYPHS: Record<WorkspaceIconKey, Component> = {
  folder: FolderSpaceIcon,
  code: CodeSpaceIcon,
  rocket: RocketSpaceIcon,
  bulb: BulbSpaceIcon,
  palette: PaletteSpaceIcon,
  book: BookSpaceIcon,
  flask: FlaskSpaceIcon,
  sprout: SproutSpaceIcon,
  target: TargetSpaceIcon,
  home: HomeSpaceIcon,
  sliders: SlidersSpaceIcon,
  sparkle: SparkleSpaceIcon
}

const glyph = computed(
  () => GLYPHS[normalizeWorkspaceIcon(props.icon)] ?? GLYPHS[DEFAULT_WORKSPACE_ICON]
)
</script>

<template>
  <component :is="glyph" />
</template>
