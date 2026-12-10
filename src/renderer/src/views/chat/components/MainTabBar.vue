<script setup lang="ts">
import { ref } from 'vue'
import UiPopover from '@/components/ui/UiPopover.vue'
import ChatIcon from '@/components/icons/ChatIcon.vue'
import ClockIcon from '@/components/icons/ClockIcon.vue'
import CodeIcon from '@/components/icons/CodeIcon.vue'
import GitBranchIcon from '@/components/icons/GitBranchIcon.vue'
import PlusIcon from '@/components/icons/PlusIcon.vue'

/**
 * 主区域标题栏的页签：对话 / 任务 / 编辑器 / Git。
 *
 * 页签按视图种类存，全部以「切到该页签、内容铺满主区域」的方式呈现，互不整页跳转。
 * 「对话」「任务」常驻，「编辑器」「Git」由最后一个「＋」下拉开启；
 * 后续加视图往菜单里补一项、再补个图标即可。
 */
type MainTabId = 'chat' | 'schedules' | 'editor' | 'git'

const props = defineProps<{
  tabs: { id: MainTabId; label: string }[]
  modelValue: MainTabId
  /** 还没有工作目录时不允许开编辑器 / Git 页签 */
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [MainTabId]
  'add-editor': []
  'add-git': []
}>()

const trigger = ref<HTMLElement | null>(null)
const open = ref(false)

function chooseEditor(): void {
  open.value = false
  emit('add-editor')
}

function chooseGit(): void {
  open.value = false
  emit('add-git')
}

function iconOf(id: MainTabId): unknown {
  if (id === 'chat') return ChatIcon
  if (id === 'schedules') return ClockIcon
  if (id === 'git') return GitBranchIcon
  return CodeIcon
}
</script>

<template>
  <div class="flex h-full min-w-0 flex-1 items-center gap-1">
    <div class="flex min-w-0 items-center gap-1 overflow-x-auto">
      <template v-for="tab in props.tabs" :key="tab.id">
        <button
          type="button"
          class="main-tab-btn flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors"
          :class="[
            props.modelValue === tab.id
              ? 'is-active bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)] text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]'
          ]"
          :title="tab.label"
          @click="emit('update:modelValue', tab.id)"
        >
          <component
            :is="iconOf(tab.id)"
            width="13"
            height="13"
            class="main-tab__icon shrink-0"
            :class="`is-${tab.id}`"
          />
          <span class="truncate">{{ tab.label }}</span>
        </button>
        <!-- 「对话」后面的固定入口（任务），点一下开/切到任务页签；常驻不随编辑器/Git 挪位 -->
        <button
          v-if="tab.id === 'chat'"
          type="button"
          class="main-tab-btn flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors"
          :class="[
            props.modelValue === 'schedules'
              ? 'is-active bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)] text-[var(--ec-fg)]'
              : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]'
          ]"
          title="任务：待办与定时任务"
          @click="emit('update:modelValue', 'schedules')"
        >
          <ClockIcon width="13" height="13" class="main-tab__icon is-schedules shrink-0" />
          <span>任务</span>
        </button>
      </template>
    </div>

    <div class="new-tab-wrap relative inline-flex shrink-0">
      <button
        ref="trigger"
        type="button"
        class="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ec-fg-muted)] transition-colors hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
        title="新建标签页"
        aria-label="新建标签页"
        :aria-expanded="open"
        :disabled="props.disabled"
        @click="open = !open"
      >
        <PlusIcon width="13" height="13" />
      </button>

      <UiPopover v-model:open="open" :anchor="trigger" :max-width="220" :gap="4">
        <div class="flex flex-col gap-0.5 p-1">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
            @click="chooseEditor"
          >
            <CodeIcon width="14" height="14" class="main-tab__icon is-editor shrink-0" />
            <span class="min-w-0 flex-1 truncate">编辑器</span>
            <span class="shrink-0 text-[10px] text-[var(--ec-fg-muted)]">工作区文件</span>
          </button>
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
            @click="chooseGit"
          >
            <GitBranchIcon width="14" height="14" class="shrink-0 text-[var(--ec-fg-muted)]" />
            <span class="min-w-0 flex-1 truncate">Git 源代码管理</span>
            <span class="shrink-0 text-[10px] text-[var(--ec-fg-muted)]">变更 / 历史</span>
          </button>
        </div>
      </UiPopover>
    </div>
  </div>
</template>

<style scoped>
.new-tab-wrap {
  -webkit-app-region: no-drag;
}

/*
 * 区块: 主区域页签图标 · .main-tab__icon
 * 每个页签图标给一个固定色相，未选中时也有颜色，选中态统一回主色。
 * 删掉这套配色时，模板里的 .main-tab__icon + is-xx 与下面几条规则一起删。
 */
.main-tab__icon {
  transition: color 0.14s ease;
}

.main-tab__icon.is-chat {
  color: var(--ec-icon-blue);
}

.main-tab__icon.is-schedules {
  color: var(--ec-icon-amber);
}

.main-tab__icon.is-editor {
  color: var(--ec-icon-teal);
}

.main-tab__icon.is-git {
  color: var(--ec-icon-orange);
}

/* 选中页签：图标跟文字一起回到前景主色，聚焦当前页 */
.main-tab-btn.is-active .main-tab__icon {
  color: var(--ec-fg);
}
</style>
