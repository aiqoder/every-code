<script setup lang="ts">
import { computed } from 'vue'
import { brandKind, brandMark, type BrandKind } from '@/components/icons/brand/marks'

const props = defineProps<{
  name: string
}>()

const kind = computed<BrandKind>(() => brandKind(props.name))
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
const mark = computed(() => brandMark(kind.value))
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
