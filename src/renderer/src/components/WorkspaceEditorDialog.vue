<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiField from '@/components/ui/UiField.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import { useMessage } from '@/components/ui/feedback'
import WorkspaceIcon from '@/components/WorkspaceIcon.vue'
import type { Workspace } from '@/api/workspaces'
import {
  WORKSPACE_ICONS,
  DEFAULT_WORKSPACE_ICON,
  normalizeWorkspaceIcon,
  type WorkspaceIconKey
} from '@/lib/workspaceIcon'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import FolderIcon from '@/views/chat/components/icons/FolderIcon.vue'

const NAME_MAX = 80
const DESCRIPTION_MAX = 1000

const props = defineProps<{
  show: boolean
  /** 传入时为编辑，否则为新建。 */
  workspace?: Workspace | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  created: [workspace: Workspace]
  updated: [workspace: Workspace]
}>()

const store = useWorkspaceStore()
const message = useMessage()

const name = ref('')
const description = ref('')
const icon = ref<WorkspaceIconKey>(DEFAULT_WORKSPACE_ICON)
/** 空间下的本地目录：一个空间可以挂多个目录，目录只是空间里的分组。 */
const directories = ref<string[]>([])
const originalDirectories = ref<string[]>([])
/** 目录路径 → Git 远端地址；只用于展示和本机记录。 */
const gitMap = ref<Record<string, string>>({})
const advancedOpen = ref(false)
const saving = ref(false)
const touched = ref(false)

const editing = computed(() => Boolean(props.workspace))
const title = computed(() => (editing.value ? '编辑工作空间' : '新建工作空间'))

const nameError = computed(() => {
  const value = name.value.trim()
  if (!value) return '请填写名称'
  if (value.length > NAME_MAX) return `名称不能超过 ${NAME_MAX} 个字符`
  return ''
})

const descriptionError = computed(() =>
  description.value.length > DESCRIPTION_MAX ? `描述不能超过 ${DESCRIPTION_MAX} 个字符` : ''
)

const invalid = computed(() => Boolean(nameError.value || descriptionError.value))

async function loadDirectories(id: number): Promise<void> {
  const value = store.directories(id)
  // 等待期间用户可能已切换/关闭弹窗，旧结果不能回写。
  if (!props.show || props.workspace?.id !== id) return
  directories.value = value
  originalDirectories.value = value.slice()
  gitMap.value = store.gitUrls(id)
}

watch(
  () => [props.show, props.workspace?.id] as const,
  ([show]) => {
    if (!show) return
    saving.value = false
    touched.value = false
    advancedOpen.value = false
    const target = props.workspace
    name.value = target?.name || ''
    description.value = target?.description || ''
    icon.value = normalizeWorkspaceIcon(target?.icon)
    directories.value = []
    originalDirectories.value = []
    gitMap.value = {}
    if (target) void loadDirectories(target.id)
  }
)

async function addDirectory(): Promise<void> {
  if (!window.api?.loop) {
    message.error('只能在桌面端选择文件夹')
    return
  }
  const picked = await window.api.loop.pickDirectory().catch(() => '')
  const path = picked.trim()
  if (!path || directories.value.includes(path)) return
  directories.value = [...directories.value, path]
  advancedOpen.value = true
  // 新增目录时探测 Git 地址并记到当前空间的目录表里（只存本机）。
  if (props.workspace) {
    const id = props.workspace.id
    const map = await store.rememberGit(id, [path])
    if (props.show && props.workspace?.id === id) gitMap.value = map
  }
}

function removeDirectory(path: string): void {
  directories.value = directories.value.filter((item) => item !== path)
}

/** 保存空间；编辑时目录变化才写回，避免无意义地覆盖本机绑定。 */
async function submit(): Promise<void> {
  touched.value = true
  if (invalid.value || saving.value) return
  const input = {
    name: name.value.trim(),
    description: description.value.trim(),
    icon: icon.value
  }
  saving.value = true
  try {
    if (props.workspace) {
      const saved = await store.update(props.workspace.id, input)
      const before = originalDirectories.value
      const after = directories.value
      const changed =
        before.length !== after.length || before.some((path, index) => path !== after[index])
      if (changed) store.setDirectories(saved.id, after)
      if (after.length) gitMap.value = await store.rememberGit(saved.id, after)
      message.success('工作空间已更新')
      emit('updated', saved)
    } else {
      const saved = await store.create(input, directories.value)
      if (directories.value.length) {
        gitMap.value = await store.rememberGit(saved.id, directories.value)
      }
      message.success('工作空间已创建')
      emit('created', saved)
    }
    emit('update:show', false)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存工作空间失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="title"
    width="34rem"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="emit('update:show', $event)"
  >
    <form class="flex flex-col gap-4" @submit.prevent="submit">
      <div>
        <span class="text-xs text-[var(--ec-fg-muted)]">图标</span>
        <div class="mt-1 flex flex-wrap gap-1.5">
          <button
            v-for="item in WORKSPACE_ICONS"
            :key="item.key"
            type="button"
            class="grid h-9 w-9 place-items-center rounded-lg border text-[var(--ec-fg-muted)] transition-colors"
            :class="
              icon === item.key
                ? 'border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
                : 'border-[var(--ec-border)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]'
            "
            :aria-pressed="icon === item.key"
            :aria-label="item.label"
            :title="item.label"
            @click="icon = item.key"
          >
            <WorkspaceIcon :icon="item.key" class="h-4 w-4" />
          </button>
        </div>
      </div>

      <label class="block">
        <span class="flex items-center justify-between text-xs text-[var(--ec-fg-muted)]">
          <span>名称 <span class="text-[var(--ec-danger)]">*</span></span>
          <span>{{ name.length }}/{{ NAME_MAX }}</span>
        </span>
        <UiField
          v-model="name"
          class="mt-1"
          autofocus
          :maxlength="NAME_MAX"
          :invalid="touched && Boolean(nameError)"
          placeholder="例如：产品官网"
        />
        <span v-if="touched && nameError" class="mt-1 block text-xs text-[var(--ec-danger)]">
          {{ nameError }}
        </span>
      </label>

      <label class="block">
        <span class="flex items-center justify-between text-xs text-[var(--ec-fg-muted)]">
          <span>描述</span>
          <span>{{ description.length }}/{{ DESCRIPTION_MAX }}</span>
        </span>
        <UiTextarea
          v-model="description"
          class="mt-1"
          :rows="4"
          :maxlength="DESCRIPTION_MAX"
          placeholder="这个工作空间用来做什么（可选）"
        />
        <span v-if="touched && descriptionError" class="mt-1 block text-xs text-[var(--ec-danger)]">
          {{ descriptionError }}
        </span>
      </label>

      <div class="rounded-lg border border-[var(--ec-border)]">
        <button
          type="button"
          class="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[var(--ec-fg-muted)]"
          :aria-expanded="advancedOpen"
          @click="advancedOpen = !advancedOpen"
        >
          <span class="flex-1">本地目录（可选，可添加多个）</span>
          <span aria-hidden="true">{{ advancedOpen ? '收起' : '展开' }}</span>
        </button>
        <div v-if="advancedOpen" class="border-t border-[var(--ec-border)] px-3 py-2">
          <p v-if="directories.length === 0" class="py-1 text-xs text-[var(--ec-fg-muted)]">
            还没有目录，新建对话时会使用默认目录。
          </p>
          <div v-for="path in directories" :key="path" class="flex items-center gap-2 py-1">
            <FolderIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm" :title="path">{{ path }}</span>
              <span
                v-if="gitMap[path]"
                class="block truncate text-[11px] text-[var(--ec-fg-muted)]"
                :title="gitMap[path]"
              >
                {{ gitMap[path] }}
              </span>
            </span>
            <button
              type="button"
              class="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-danger)]"
              @click="removeDirectory(path)"
            >
              移除
            </button>
          </div>
          <button
            type="button"
            class="mt-1 rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
            @click="addDirectory"
          >
            添加目录
          </button>
        </div>
      </div>
    </form>
    <template #footer>
      <UiButton :disabled="saving" @click="emit('update:show', false)">取消</UiButton>
      <UiButton type="primary" :loading="saving" :disabled="invalid" @click="submit">
        {{ editing ? '保存' : '创建' }}
      </UiButton>
    </template>
  </UiDialog>
</template>
