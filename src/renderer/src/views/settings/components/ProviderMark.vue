<script setup lang="ts">
import { computed } from 'vue'
import { brandKind, brandMark } from '@/components/icons/brand/marks'
import GenericMark from '@/components/icons/brand/GenericMark.vue'

const props = defineProps<{
  name: string
}>()

/** 已知厂商走品牌标记组件，其余用首字母色块。 */
const mark = computed(() => brandMark(brandKind(props.name)))
</script>

<template>
  <component :is="mark" v-if="mark" class="h-[22px] w-[22px] shrink-0" />
  <GenericMark v-else :name="name" class="h-[22px] w-[22px] shrink-0" />
</template>
