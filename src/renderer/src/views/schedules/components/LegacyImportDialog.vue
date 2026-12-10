<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useMessage } from '@/components/ui/feedback'
import { DEFAULT_AGENT_LABEL, isLegacyBuiltinKey } from '@shared/builtinAgent'
import type { LegacyScheduleRead, ScheduledTask } from '@shared/schedule'
import {
  importLegacyTasksOnce,
  previewLegacyImport,
  type LegacyImportResult
} from '../legacyMigration'

/**
 * 旧版本任务导入确认：先展示只读摘要和将导入的条目，
 * 用户明确点「导入」后才上传，且全部默认停用。
 */
const props = defineProps<{
  show: boolean
  payload: LegacyScheduleRead | null
  workspaceId: number
  workspacePath: string
  /** 当前空间下的全部目录；旧任务落在其中任一目录都算当前空间。 */
  workspacePaths?: string[]
  spaceName: string
  existing: ScheduledTask[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  done: [result: LegacyImportResult]
}>()

const message = useMessage()
const busy = ref(false)

const plan = computed(() => {
  if (!props.payload?.fileFound || !Number.isInteger(props.workspaceId) || props.workspaceId < 0)
    return null
  return previewLegacyImport(props.payload, {
    workspaceId: props.workspaceId,
    currentPath: props.workspacePath,
    currentPaths: props.workspacePaths || [],
    existing: props.existing
  })
})

const spaceDirs = computed(() => {
  const list: string[] = []
  for (const path of [props.workspacePath, ...(props.workspacePaths || [])]) {
    const value = (path || '').trim()
    if (value && !list.includes(value)) list.push(value)
  }
  return list
})

const importable = computed(() => plan.value?.importable || [])
const canImport = computed(() =>
  Boolean(plan.value && spaceDirs.value.length > 0 && importable.value.length > 0 && !busy.value)
)

watch(
  () => props.show,
  (show) => {
    if (!show) busy.value = false
  }
)

function close(): void {
  if (busy.value) return
  emit('update:show', false)
}

/** 旧任务里已下线的内置智能体显示为默认智能体。 */
function legacyAgentLabel(task: { agentId: string; agentName: string }): string {
  if (isLegacyBuiltinKey(task.agentId)) return DEFAULT_AGENT_LABEL
  return task.agentName || task.agentId
}

async function start(): Promise<void> {
  if (!canImport.value || !props.payload) return
  busy.value = true
  const result = await importLegacyTasksOnce({
    workspaceId: props.workspaceId,
    currentPath: props.workspacePath,
    currentPaths: props.workspacePaths || [],
    existing: props.existing
  })
  busy.value = false
  if (!result) {
    message.error('当前账号或分组已变更，请重新打开任务页再导入')
    return
  }
  emit('done', result)
  emit('update:show', false)
}
</script>

<template>
  <UiDialog
    :show="show"
    title="导入旧版本任务"
    width="520px"
    :mask-closable="!busy"
    :close-on-esc="!busy"
    :closable="!busy"
    @update:show="close"
  >
    <div class="space-y-3 text-sm leading-6">
      <p>
        旧版本任务保存在本机
        <code class="path">{{ payload?.filePath || 'schedules.json' }}</code>
        。导入只读取这个文件，不会修改或删除它。
      </p>
      <p>
        导入目标：<strong>{{ spaceName || '当前分组' }}</strong>
        <template v-if="spaceDirs.length === 1">
          （<code class="path">{{ spaceDirs[0] }}</code
          >）
        </template>
        <template v-else-if="spaceDirs.length > 1">
          （该分组下的 {{ spaceDirs.length }} 个目录）
        </template>
      </p>
      <ul v-if="spaceDirs.length > 1" class="dirs" aria-label="当前分组目录">
        <li v-for="path in spaceDirs" :key="path">
          <code class="path">{{ path }}</code>
        </li>
      </ul>
      <p v-if="spaceDirs.length === 0" class="warn">
        当前分组还没有登记执行目录，无法判断旧任务归属。请先在分组里添加目录后再导入。
      </p>
      <p v-else class="warn">
        导入会把执行目录属于本分组的旧任务上传到当前登录的服务器账号，并默认设为「已暂停」，
        需要你确认后再启用。旧运行记录仍保留在原文件里，不会上传。
      </p>
      <p v-if="plan?.ambiguous" class="warn">
        这个目录同时绑定在其他分组上。本次只导入到「{{ spaceName || '当前分组' }}」，
        其他分组不会收到任务。
      </p>

      <dl v-if="plan" class="summary">
        <div>
          <dt>将导入</dt>
          <dd>{{ importable.length }} 个</dd>
        </div>
        <div>
          <dt>已导入过</dt>
          <dd>{{ plan.alreadyImported }} 个</dd>
        </div>
        <div>
          <dt>当前分组已有</dt>
          <dd>{{ plan.duplicate }} 个</dd>
        </div>
        <div>
          <dt>不属于当前分组</dt>
          <dd>{{ plan.skipped }} 个</dd>
        </div>
        <div v-if="plan.invalid > 0">
          <dt>条目损坏</dt>
          <dd>{{ plan.invalid }} 个无法解析</dd>
        </div>
        <div>
          <dt>旧运行记录</dt>
          <dd>{{ plan.runs }} 条留在原文件</dd>
        </div>
      </dl>

      <ul v-if="importable.length > 0" class="items" aria-label="将导入的旧任务">
        <li v-for="item in importable" :key="item.task.legacyId">
          <span class="name">{{ item.task.name }}</span>
          <span class="agent">{{ legacyAgentLabel(item.task) }}</span>
        </li>
      </ul>
      <p v-else-if="plan && spaceDirs.length > 0" class="muted">
        没有需要导入的旧任务。其他分组的旧任务请切换到对应分组后再导入。
      </p>
    </div>

    <template #footer>
      <UiButton :disabled="busy" @click="close">取消</UiButton>
      <UiButton type="primary" :disabled="!canImport" :loading="busy" @click="start">
        导入
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.path {
  padding: 1px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--ec-fg) 8%, transparent);
  font-size: 12px;
  word-break: break-all;
}

.warn {
  color: var(--ec-attention);
}

.dirs {
  max-height: 84px;
  margin: 0;
  padding: 0 0 0 2px;
  overflow: auto;
  list-style: none;
}

.dirs li + li {
  margin-top: 2px;
}

.muted {
  color: var(--ec-fg-muted);
}

.summary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 16px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--ec-border);
  border-radius: 8px;
}

.summary > div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}

.summary dt {
  color: var(--ec-fg-muted);
}

.summary dd {
  margin: 0;
}

.items {
  max-height: 180px;
  margin: 0;
  padding: 0 0 0 2px;
  overflow: auto;
  list-style: none;
}

.items li {
  display: flex;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--ec-border) 60%, transparent);
}

.items li:last-child {
  border-bottom: 0;
}

.items .name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.items .agent {
  flex-shrink: 0;
  color: var(--ec-fg-muted);
  font-size: 12px;
}
</style>
