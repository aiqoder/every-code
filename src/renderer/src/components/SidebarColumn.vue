<script setup lang="ts">
import SidebarFooter from '@/components/SidebarFooter.vue'
import WorkspaceNav from '@/components/WorkspaceNav.vue'

/**
 * 左侧栏：图标导航 + 页面自己的列表（目录 / 任务 / 能力中心），
 * 底部统一是账号菜单和设置按钮，横跨导航和列表两块。
 *
 * 圆角和外边距由 AppLayout 那张大卡片统一负责，这里只铺自己的底色：
 * 导航和列表同色，中间不画竖线。整块也不许划词选中（容器上加 sidebar-no-select）。
 */
defineProps<{
  /** 一级入口高亮；任务页不从图标栏进入，可以不传。 */
  active?: 'chat' | 'agents'
}>()

const mac = window.electron?.process.platform === 'darwin'
</script>

<template>
  <div class="sidebar-no-select flex min-h-0 shrink-0 flex-col bg-[var(--ec-list)]">
    <!-- macOS 红绿灯留白：顶栏撤掉后由这截承接，同时作为窗口拖拽区 -->
    <div v-if="mac" class="window-drag h-[38px] shrink-0" />
    <div class="flex min-h-0 flex-1">
      <WorkspaceNav :active="active" />
      <slot />
    </div>
    <SidebarFooter />
  </div>
</template>
