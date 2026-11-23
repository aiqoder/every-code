<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import {
  createLibraryTool,
  deleteLibraryTool,
  listLibraryTools,
  updateLibraryTool,
  type LibraryTool,
  type LibraryToolBody
} from '@/api/library'
import ToolFormDialog from './ToolFormDialog.vue'
import { canEditTool, isPackageEntry, originOf, readonlyToolTip } from './rules'

/**
 * 服务端工具库（当前账号自己的条目）。
 * 与 Web 控制台一致：预定义与全局条目不在这个视角展示，插件包条目只读。
 */

const props = defineProps<{
  loggedIn: boolean
  /** 能力中心触发一键重新同步时自增，面板据此重拉列表。 */
  reloadToken?: number
}>()

const emit = defineEmits<{
  count: [value: number]
}>()

const message = useMessage()
const dialog = useDialog()

const loading = ref(false)
const failed = ref(false)
const saving = ref(false)
const tools = ref<LibraryTool[]>([])
const keyword = ref('')

const formOpen = ref(false)
const editing = ref<LibraryTool | null>(null)

/**
 * 只展示用户自己建的工具：管理员全局、服务端预定义、插件包同步的条目
 * 都不进这个视角，避免用户在这里改到插件的东西。
 */
const ownTools = computed(() =>
  tools.value.filter(
    (item) => !item.isGlobal && originOf(item) !== 'predefined' && !isPackageEntry(item)
  )
)

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return ownTools.value
  return ownTools.value.filter((item) =>
    [item.name, item.displayName, item.description].join('\n').toLowerCase().includes(kw)
  )
})

const takenNames = computed(() =>
  ownTools.value
    .filter((item) => item.id !== editing.value?.id)
    .map((item) => item.name.toLowerCase())
)

/** 列表加载后再上报：挂载瞬间 ownTools 必然是空数组，立即上报会把侧栏数字刷成 0。 */
watch(ownTools, (list) => emit('count', list.length))

watch(
  () => props.loggedIn,
  (loggedIn) => {
    if (loggedIn) void load()
    else tools.value = []
  }
)

watch(
  () => props.reloadToken,
  () => {
    if (props.loggedIn) void load()
  }
)

onMounted(() => {
  if (props.loggedIn) void load()
})

async function load(): Promise<void> {
  loading.value = true
  failed.value = false
  try {
    tools.value = await listLibraryTools()
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  editing.value = null
  formOpen.value = true
}

function openEdit(tool: LibraryTool): void {
  if (!canEditTool(tool)) {
    message.info(readonlyToolTip(tool))
    return
  }
  editing.value = tool
  formOpen.value = true
}

async function onSave(body: LibraryToolBody): Promise<void> {
  saving.value = true
  try {
    if (editing.value) {
      await updateLibraryTool(editing.value.id, body)
      message.success('工具已更新')
    } else {
      await createLibraryTool(body)
      message.success('工具已创建')
    }
    formOpen.value = false
    editing.value = null
    await load()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存工具失败')
  } finally {
    saving.value = false
  }
}

function remove(tool: LibraryTool): void {
  if (!canEditTool(tool)) {
    message.info(readonlyToolTip(tool))
    return
  }
  const content =
    tool.usedBy > 0
      ? `工具「${tool.name}」正被 ${tool.usedBy} 个智能体引用，删除后这些智能体将失去该工具。确定删除？`
      : `确定删除工具「${tool.name}」？`
  dialog.warning({
    title: '删除确认',
    content,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      try {
        await deleteLibraryTool(tool.id)
        message.success('工具已删除')
        await load()
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除工具失败')
      }
    }
  })
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div
      class="window-drag flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <p class="min-w-0 flex-1 truncate text-sm font-medium">工具库</p>
      <input
        v-model="keyword"
        type="search"
        placeholder="搜索工具"
        aria-label="搜索工具"
        class="h-7 w-44 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
      <UiButton size="small" :disabled="loading || !loggedIn" @click="load">刷新</UiButton>
      <UiButton size="small" type="primary" :disabled="!loggedIn" @click="openCreate">
        新建工具
      </UiButton>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 pb-4 pt-3">
      <p v-if="!loggedIn" class="py-3 text-xs text-[var(--ec-fg-muted)]">
        登录后可以维护服务端工具库。
      </p>
      <template v-else>
        <p class="mb-3 text-xs leading-5 text-[var(--ec-fg-muted)]">
          这里维护你自己创建的工具，智能体在服务端控制台绑定它们；客户端执行的工具需要 Every Buddy
          在线才能运行。插件包带来的工具随插件同步，不在这个视角展示。
        </p>
        <p v-if="loading" class="py-3 text-xs text-[var(--ec-fg-muted)]">正在加载工具库…</p>
        <p v-else-if="failed" class="py-3 text-xs text-[var(--ec-danger)]">
          工具库加载失败，
          <button type="button" class="underline" @click="load">重试</button>
        </p>
        <template v-else>
          <table v-if="filtered.length" class="w-full border-collapse text-sm">
            <thead>
              <tr
                class="border-b border-[var(--ec-border)] text-left text-xs text-[var(--ec-fg-muted)]"
              >
                <th class="py-2 pr-3 font-medium">名称</th>
                <th class="py-2 pr-3 font-medium">说明</th>
                <th class="py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="tool in filtered"
                :key="tool.id"
                class="border-b border-[var(--ec-border)] align-top"
              >
                <td class="max-w-[180px] py-2 pr-3">
                  <span class="block truncate font-medium" :title="tool.name">{{ tool.name }}</span>
                </td>
                <td class="max-w-[240px] py-2 pr-3">
                  <span class="line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]">
                    {{ tool.description || '—' }}
                  </span>
                </td>
                <td class="py-2 text-right whitespace-nowrap">
                  <template v-if="canEditTool(tool)">
                    <button
                      type="button"
                      class="rounded-md px-1.5 text-xs text-[var(--ec-accent)] hover:underline"
                      @click="openEdit(tool)"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      class="rounded-md px-1.5 text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
                      @click="remove(tool)"
                    >
                      删除
                    </button>
                  </template>
                  <span
                    v-else
                    class="cursor-help border-b border-dashed border-current text-xs text-[var(--ec-fg-muted)]"
                    :title="readonlyToolTip(tool)"
                  >
                    只读
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="py-3 text-xs text-[var(--ec-fg-muted)]">
            {{ keyword.trim() ? '没有匹配的工具' : '还没有工具，点「新建工具」创建第一个' }}
          </p>
        </template>
      </template>
    </div>

    <ToolFormDialog
      v-model:show="formOpen"
      :initial="editing"
      :taken-names="takenNames"
      :busy="saving"
      @save="onSave"
    />
  </div>
</template>
