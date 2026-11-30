<script setup lang="ts">
import { computed } from 'vue'
import OpenAIMark from '@/components/icons/brand/OpenAIMark.vue'
import GeminiMark from '@/components/icons/brand/GeminiMark.vue'
import AnthropicMark from '@/components/icons/brand/AnthropicMark.vue'
import DeepSeekMark from '@/components/icons/brand/DeepSeekMark.vue'
import MoonshotMark from '@/components/icons/brand/MoonshotMark.vue'
import ZhipuMark from '@/components/icons/brand/ZhipuMark.vue'
import MiniMaxMark from '@/components/icons/brand/MiniMaxMark.vue'
import QwenMark from '@/components/icons/brand/QwenMark.vue'

const props = defineProps<{
  name: string
}>()

type Glyph =
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'deepseek'
  | 'moonshot'
  | 'zhipu'
  | 'minimax'
  | 'qwen'
  | 'generic'

const kind = computed<Glyph>(() => glyphKind(props.name))
const letter = computed(() => {
  const ch = props.name.trim().charAt(0)
  return ch ? ch.toUpperCase() : '?'
})
const color = computed(() => {
  let hash = 0
  for (const ch of props.name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return `hsl(${hash % 360} 52% 46%)`
})

/** 已知厂商走品牌标记组件，其余用首字母色块。 */
const MARKS = {
  openai: OpenAIMark,
  gemini: GeminiMark,
  anthropic: AnthropicMark,
  deepseek: DeepSeekMark,
  moonshot: MoonshotMark,
  zhipu: ZhipuMark,
  minimax: MiniMaxMark,
  qwen: QwenMark
} as const

const mark = computed(() => (kind.value === 'generic' ? null : MARKS[kind.value]))

function glyphKind(name: string): Glyph {
  const n = name.toLowerCase()
  if (n.includes('openai') || n.includes('gpt')) return 'openai'
  if (n.includes('gemini') || n.includes('google')) return 'gemini'
  if (n.includes('anthropic') || n.includes('claude')) return 'anthropic'
  if (n.includes('deepseek')) return 'deepseek'
  if (n.includes('moonshot') || n.includes('kimi') || n.includes('月之暗面')) return 'moonshot'
  if (n.includes('zhipu') || n.includes('智谱') || n.includes('glm')) return 'zhipu'
  if (n.includes('minimax')) return 'minimax'
  if (n.includes('qwen') || n.includes('通义') || n.includes('千问')) return 'qwen'
  return 'generic'
}
</script>

<template>
  <span
    v-if="!mark"
    class="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-[7px] text-[12px] font-bold text-white"
    :style="{ background: color }"
    aria-hidden="true"
  >
    {{ letter }}
  </span>
  <component :is="mark" v-else class="h-[22px] w-[22px] shrink-0" />
</template>
