<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiField from '@/components/ui/UiField.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useMessage } from '@/components/ui/feedback'
import type { SelectOption } from '@/components/ui/types'
import { folderLabel } from '@/lib/workspaceLabel'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import GitRepoIcon from '@/components/icons/GitRepoIcon.vue'

/**
 * 新建项目：一次选好分组、项目名与 Git 地址。
 *
 * - 不填地址：在作品根下按项目名建空目录（顺手 git init）。
 * - 填了地址：在作品根下按项目名建目录并 git clone 进去。
 * - 也可以直接选一个已有文件夹当作项目（此时只登记、不创建、不克隆）。
 *
 * 确认后把结果抛给 ChatView：登记到所选分组、切到该项目并新建对话。
 */
const props = defineProps<{
  show: boolean
  /** 可选分组；空数组表示只有「未分组」 */
  groups: Array<{ id: number; name: string; count?: number }>
  /** 打开时的默认分组；null 表示未分组 */
  defaultGroupId: number | null
  /** 拖入文件夹时带进来的路径，打开时预填为已有文件夹 */
  initialPath?: string
}>()

export interface NewProjectResult {
  /** 创建/克隆出来的新目录；选已有文件夹时为空串 */
  path: string
  /** 用户起的项目名（选已有文件夹时取文件夹名） */
  name: string
  /** 归属分组；null 表示未分组 */
  groupId: number | null
  /** 选的是已有文件夹：只需登记，不再创建 */
  existing: boolean
}

const emit = defineEmits<{
  'update:show': [value: boolean]
  created: [result: NewProjectResult]
}>()

const message = useMessage()

const UNGROUPED = 0
const name = ref('')
const groupId = ref<number>(UNGROUPED)
const gitUrl = ref('')
/** 选中的已有文件夹；为空表示按项目名在作品根下新建 */
const existingPath = ref('')
const saving = ref(false)

const editingFolder = computed(() => Boolean(existingPath.value))

const groupOptions = computed<SelectOption[]>(() => [
  ...props.groups.map((group) => ({
    label: group.name || `分组 #${group.id}`,
    value: group.id,
    title: group.name || `分组 #${group.id}`
  })),
  { label: '未分组', value: UNGROUPED, divided: props.groups.length > 0 }
])

/** Git 地址只拦明显不合法的输入，真正的合法性交给 git。 */
const gitUrlError = computed(() => {
  const value = gitUrl.value.trim()
  if (!value) return ''
  if (/\s/.test(value)) return 'Git 地址里不能有空格'
  const looksLikeUrl = /^(?:[a-z][a-z0-9+.-]*:\/\/|[^/@\s]+@[^/\s]+:)/i.test(value)
  return looksLikeUrl ? '' : '请填写完整的 Git 地址（https:// 或 git@host:repo）'
})

const nameError = computed(() => {
  if (editingFolder.value) return ''
  return name.value.trim() ? '' : '请填写项目名称'
})

const canSave = computed(() => !saving.value && !nameError.value && !gitUrlError.value)

function reset(): void {
  saving.value = false
  name.value = ''
  groupId.value = props.defaultGroupId ?? UNGROUPED
  gitUrl.value = ''
  existingPath.value = ''
}

/** 默认分组可能随当前作用域变化，弹窗没打开时跟着同步。 */
watch(
  () => props.defaultGroupId,
  (value) => {
    if (!props.show) groupId.value = value ?? UNGROUPED
  }
)

watch(
  () => props.show,
  (show) => {
    if (!show) return
    reset()
    const preset = (props.initialPath || '').trim()
    if (preset) {
      existingPath.value = preset
      name.value = folderLabel(preset)
    }
  }
)

async function chooseFolder(): Promise<void> {
  if (!window.api?.loop) {
    message.error('只能在桌面端选择文件夹')
    return
  }
  const picked = (await window.api.loop.pickDirectory().catch(() => '')).trim()
  if (!picked) return
  existingPath.value = picked
  if (!name.value.trim()) name.value = folderLabel(picked)
  // 选已有文件夹时不再克隆，地址框清掉避免误会。
  gitUrl.value = ''
}

function clearFolder(): void {
  existingPath.value = ''
}

async function confirm(): Promise<void> {
  if (!canSave.value) return
  const group = groupId.value === UNGROUPED ? null : groupId.value
  const shownName = name.value.trim()

  // 已有文件夹：只登记，由 ChatView 处理分组与切换。
  if (existingPath.value) {
    emit('created', {
      path: existingPath.value,
      name: shownName || folderLabel(existingPath.value),
      groupId: group,
      existing: true
    })
    emit('update:show', false)
    return
  }

  if (!window.api?.loop?.cloneProject) {
    message.error('只能在桌面端新建项目')
    return
  }
  saving.value = true
  try {
    const result = await window.api.loop.cloneProject({
      name: shownName,
      gitUrl: gitUrl.value.trim() || undefined
    })
    if (!result.ok || !result.project) {
      message.error(result.error || '新建项目失败')
      return
    }
    emit('created', {
      path: result.project.path,
      name: result.project.displayName || shownName,
      groupId: group,
      existing: false
    })
    emit('update:show', false)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '新建项目失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiDialog
    :show="show"
    title="新建项目"
    width="32rem"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="emit('update:show', $event)"
  >
    <!-- 区块: 新建项目弹窗 · .new-project -->
    <form class="new-project flex flex-col gap-4" @submit.prevent="confirm">
      <label class="new-project__row block">
        <span class="text-xs text-[var(--ec-fg-muted)]">分组</span>
        <UiSelect
          v-model="groupId"
          class="mt-1"
          :options="groupOptions"
          placeholder="选择分组"
          :disabled="saving"
        />
      </label>

      <label class="new-project__row block">
        <span class="text-xs text-[var(--ec-fg-muted)]">项目名称</span>
        <UiField
          v-model="name"
          class="mt-1"
          autofocus
          :maxlength="40"
          :disabled="saving"
          placeholder="例如：记账小程序"
        />
      </label>

      <div class="new-project__folder">
        <span class="text-xs text-[var(--ec-fg-muted)]">项目文件夹</span>
        <div
          class="new-project__folder-box mt-1 flex items-center gap-2 rounded-md border border-[var(--ec-border)] px-3 py-2"
        >
          <FolderIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
          <span
            class="min-w-0 flex-1 truncate text-sm"
            :class="existingPath ? 'text-[var(--ec-fg)]' : 'text-[var(--ec-fg-muted)]'"
            :title="existingPath"
          >
            {{ existingPath || '留空则在项目根目录下自动创建' }}
          </span>
          <button
            v-if="existingPath"
            type="button"
            class="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
            :disabled="saving"
            @click="clearFolder"
          >
            改用新建
          </button>
          <button
            type="button"
            class="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
            :disabled="saving"
            @click="chooseFolder"
          >
            选择已有文件夹
          </button>
        </div>
      </div>

      <label v-if="!editingFolder" class="new-project__row block">
        <span class="flex items-center gap-1.5 text-xs text-[var(--ec-fg-muted)]">
          <GitRepoIcon class="h-3.5 w-3.5" :stroke-width="1.6" />
          Git 地址（可选）
        </span>
        <UiField
          v-model="gitUrl"
          class="mt-1"
          type="url"
          :disabled="saving"
          :invalid="Boolean(gitUrlError)"
          placeholder="https://github.com/user/repo.git"
        />
        <span v-if="gitUrlError" class="mt-1 block text-xs text-[var(--ec-danger)]">
          {{ gitUrlError }}
        </span>
        <span v-else class="mt-1 block text-xs text-[var(--ec-fg-muted)]">
          填写后会把仓库克隆到新项目文件夹；留空则新建空项目。
        </span>
      </label>
    </form>
    <template #footer>
      <UiButton :disabled="saving" @click="emit('update:show', false)">取消</UiButton>
      <UiButton type="primary" :loading="saving" :disabled="!canSave" @click="confirm">
        {{ saving ? '正在克隆…' : '创建项目' }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
/* 新建项目弹窗：删掉整个弹窗时，模板那段表单与这条规则一起删。 */
.new-project {
  min-width: 0;
}

/* 项目文件夹行：和弹窗其它字段同高，避免按钮把行撑得忽高忽低。 */
.new-project__folder-box {
  min-height: 38px;
}
</style>
