<script setup lang="ts">
import { computed } from 'vue'

/**
 * 文件树里的小图标。
 *
 * 目录用 SVG（展开/收起两态）；文件用「彩色角标 + 1~3 字符」的方式区分类型，
 * 覆盖常见代码、样式、配置、文档、图片、压缩包等，未知类型回落到通用文档图标。
 * 角标只用内联样式，亮/暗主题都不依赖外部 CSS 变量。
 */
const props = defineProps<{
  /** 文件名或目录名 */
  name: string
  dir?: boolean
  /** 目录是否展开（决定文件夹图标形态） */
  open?: boolean
  size?: number
}>()

interface Spec {
  label: string
  color: string
}

const EXT: Record<string, Spec> = {
  ts: { label: 'TS', color: '#2f74c0' },
  tsx: { label: 'TS', color: '#2f74c0' },
  mts: { label: 'TS', color: '#2f74c0' },
  cts: { label: 'TS', color: '#2f74c0' },
  js: { label: 'JS', color: '#b07d0a' },
  jsx: { label: 'JS', color: '#b07d0a' },
  mjs: { label: 'JS', color: '#b07d0a' },
  cjs: { label: 'JS', color: '#b07d0a' },
  vue: { label: 'V', color: '#2f9e6e' },
  json: { label: '{}', color: '#6b7280' },
  jsonc: { label: '{}', color: '#6b7280' },
  md: { label: 'M', color: '#c0392b' },
  mdx: { label: 'M', color: '#c0392b' },
  css: { label: '#', color: '#a34d8a' },
  scss: { label: '#', color: '#a34d8a' },
  sass: { label: '#', color: '#a34d8a' },
  less: { label: '#', color: '#a34d8a' },
  html: { label: '<>', color: '#c2410c' },
  htm: { label: '<>', color: '#c2410c' },
  py: { label: 'Py', color: '#2b6cb0' },
  go: { label: 'Go', color: '#0e7490' },
  rs: { label: 'Rs', color: '#9a3412' },
  java: { label: 'J', color: '#9a3412' },
  kt: { label: 'K', color: '#7c3aed' },
  c: { label: 'C', color: '#4f46e5' },
  h: { label: 'C', color: '#4f46e5' },
  cc: { label: 'C', color: '#4f46e5' },
  cpp: { label: 'C', color: '#4f46e5' },
  hpp: { label: 'C', color: '#4f46e5' },
  cs: { label: 'C#', color: '#4f46e5' },
  sh: { label: '$_', color: '#3f6212' },
  bash: { label: '$_', color: '#3f6212' },
  zsh: { label: '$_', color: '#3f6212' },
  fish: { label: '$_', color: '#3f6212' },
  ps1: { label: 'PS', color: '#3f6212' },
  yml: { label: 'Y', color: '#6b7280' },
  yaml: { label: 'Y', color: '#6b7280' },
  toml: { label: 'T', color: '#6b7280' },
  ini: { label: 'CFG', color: '#6b7280' },
  conf: { label: 'CFG', color: '#6b7280' },
  env: { label: 'ENV', color: '#6b7280' },
  sql: { label: 'DB', color: '#0e7490' },
  png: { label: 'IMG', color: '#7c3aed' },
  jpg: { label: 'IMG', color: '#7c3aed' },
  jpeg: { label: 'IMG', color: '#7c3aed' },
  gif: { label: 'IMG', color: '#7c3aed' },
  webp: { label: 'IMG', color: '#7c3aed' },
  avif: { label: 'IMG', color: '#7c3aed' },
  bmp: { label: 'IMG', color: '#7c3aed' },
  ico: { label: 'IMG', color: '#7c3aed' },
  svg: { label: 'SVG', color: '#7c3aed' },
  pdf: { label: 'PDF', color: '#b91c1c' },
  doc: { label: 'W', color: '#1e40af' },
  docx: { label: 'W', color: '#1e40af' },
  xls: { label: 'X', color: '#166534' },
  xlsx: { label: 'X', color: '#166534' },
  csv: { label: 'CSV', color: '#166534' },
  zip: { label: 'ZIP', color: '#6b7280' },
  gz: { label: 'ZIP', color: '#6b7280' },
  tar: { label: 'ZIP', color: '#6b7280' },
  '7z': { label: 'ZIP', color: '#6b7280' },
  lock: { label: 'L', color: '#6b7280' },
  txt: { label: 'TXT', color: '#6b7280' },
  log: { label: 'LOG', color: '#6b7280' }
}

/** 无扩展名但很常见的文件名 */
const NAMES: Record<string, Spec> = {
  dockerfile: { label: 'D', color: '#0e7490' },
  'docker-compose.yml': { label: 'D', color: '#0e7490' },
  makefile: { label: 'MK', color: '#6b7280' },
  'go.mod': { label: 'Go', color: '#0e7490' },
  'go.sum': { label: 'L', color: '#6b7280' },
  'cargo.toml': { label: 'T', color: '#6b7280' },
  'package.json': { label: '{}', color: '#2f9e6e' },
  'package-lock.json': { label: 'L', color: '#6b7280' },
  'tsconfig.json': { label: 'TS', color: '#2f74c0' },
  '.gitignore': { label: 'GIT', color: '#6b7280' },
  '.gitattributes': { label: 'GIT', color: '#6b7280' },
  '.editorconfig': { label: 'CFG', color: '#6b7280' },
  '.npmrc': { label: 'N', color: '#6b7280' }
}

const iconSize = computed(() => props.size || 14)

const spec = computed<Spec | null>(() => {
  const name = props.name.toLowerCase()
  if (NAMES[name]) return NAMES[name]
  if (name.startsWith('.') && !name.slice(1).includes('.')) {
    return { label: 'CFG', color: '#6b7280' }
  }
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  return EXT[name.slice(dot + 1)] || null
})

const badgeStyle = computed(() => {
  const item = spec.value
  if (!item) return {}
  const s = iconSize.value
  return {
    width: `${s}px`,
    height: `${s}px`,
    lineHeight: `${s}px`,
    borderRadius: `${Math.round(s / 3.5)}px`,
    // 颜色只做点缀，背景保持低饱和，暗色主题下也不会糊成一块
    color: item.color,
    background: `color-mix(in srgb, ${item.color} 14%, transparent)`,
    fontSize: `${Math.max(6, Math.round(s * 0.54))}px`
  }
})
</script>

<template>
  <span
    class="ec-fileicon inline-flex shrink-0 items-center justify-center"
    :style="{ width: `${iconSize}px`, height: `${iconSize}px` }"
  >
    <!-- 目录 -->
    <svg
      v-if="dir"
      :width="iconSize"
      :height="iconSize"
      viewBox="0 0 24 24"
      fill="none"
      stroke="#d9a441"
      stroke-width="1.7"
      aria-hidden="true"
    >
      <path v-if="open" d="M3 8a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v2H5l-2 6V8z" />
      <path v-else d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path
        v-if="open"
        d="M3.5 14h17l-1.8 5.2a2 2 0 0 1-1.9 1.3H5.2a2 2 0 0 1-1.9-1.4z"
        stroke="#b8863b"
      />
    </svg>

    <!-- 文件类型角标 -->
    <span
      v-else-if="spec"
      class="flex items-center justify-center font-bold tracking-tight"
      :style="badgeStyle"
      aria-hidden="true"
      >{{ spec.label }}</span
    >

    <!-- 未知类型：通用文档 -->
    <svg
      v-else
      :width="iconSize"
      :height="iconSize"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      class="opacity-45"
      aria-hidden="true"
    >
      <path d="M6 2h8l4 4v16H6z" />
      <path d="M14 2v4h4" />
    </svg>
  </span>
</template>

<style scoped>
.ec-fileicon {
  vertical-align: middle;
}
</style>
