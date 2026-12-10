<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import DetailPanel from '@/components/detail/DetailPanel.vue'
import { routeWorkspaceId } from '@/api/workspaces'

/**
 * 独立窗口里的详情面板。
 *
 * 路由参数只带目录，标签仍按目录从 localStorage 恢复；浏览器标签会由主进程
 * 在当前窗口重新创建，因此和停靠面板是两份独立视图（互不抢焦点）。
 * 面板与停靠态共用 DetailPanel；会话列表由组件自己按空间 + 目录加载，
 * 选择/重命名/删除动作通过 IPC 交回主窗口，避免两套业务实现。
 */
const route = useRoute()
const dir = computed(() => String(route.query.dir || ''))
const workspaceId = computed(() => routeWorkspaceId(route.query.workspaceId) ?? 0)

function closeWindow(): void {
  void window.api?.detailWindow?.close()
}
</script>

<template>
  <div class="h-full w-full overflow-hidden bg-[var(--ec-canvas-subtle)]">
    <DetailPanel
      :dir="dir"
      :workspace-id="workspaceId"
      mode="standalone"
      @dock="closeWindow"
      @close="closeWindow"
    />
  </div>
</template>
