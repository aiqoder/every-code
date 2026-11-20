<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiField from '@/components/ui/UiField.vue'
import { useMessage } from '@/components/ui/feedback'
import { folderLabel } from '@/lib/workspaceLabel'
import FolderIcon from '@/views/chat/components/icons/FolderIcon.vue'

const props = withDefaults(
  defineProps<{
    show: boolean
    /** 拖入或外部指定的文件夹，打开时直接预填。 */
    initialPath?: string
    /** 编辑已有目录时带上的名称。 */
    initialName?: string
    /** create：新建目录；edit：编辑已有目录的名称。 */
    mode?: 'create' | 'edit'
    /** 系统默认目录，名称固定显示为「默认目录」。 */
    defaultWorkspace?: string
  }>(),
  { initialPath: '', initialName: '', mode: 'create', defaultWorkspace: '' }
)

const emit = defineEmits<{
  'update:show': [value: boolean]
  created: [entry: { path: string; name: string }]
}>()

const message = useMessage()
const path = ref('')
const name = ref('')
const saving = ref(false)

const isDefault = computed(
  () => Boolean(path.value) && path.value === (props.defaultWorkspace || '').trim()
)
const editing = computed(() => props.mode === 'edit')
const title = computed(() => (editing.value ? '编辑目录' : '新建目录'))
const chooseLabel = computed(() => (path.value ? '选择其他文件夹' : '选择文件夹'))
const canSave = computed(() => Boolean(path.value.trim() && name.value.trim()) && !saving.value)

/** 默认名称取末级文件夹名；系统默认目录固定叫「默认目录」。 */
function defaultName(value: string): string {
  return folderLabel(value, props.defaultWorkspace || '')
}

function fill(value: string): void {
  path.value = value
  name.value = defaultName(value)
}

async function chooseFolder(): Promise<void> {
  if (!window.api?.loop) {
    message.error('只能在桌面端选择文件夹')
    return
  }
  const picked = await window.api.loop.pickDirectory().catch(() => '')
  if (picked) fill(picked)
}

async function confirm(): Promise<void> {
  const target = path.value.trim()
  const label = name.value.trim()
  if (!target || !label || saving.value) return
  if (!window.api?.loop) {
    message.error('只能在桌面端创建目录')
    return
  }
  saving.value = true
  try {
    await window.api.loop.setWorkspaceName(target, label)
    emit('created', { path: target, name: label })
    emit('update:show', false)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '创建目录失败')
  } finally {
    saving.value = false
  }
}

watch(
  () => props.show,
  (show) => {
    if (!show) return
    saving.value = false
    const preset = (props.initialPath || '').trim()
    if (preset) {
      fill(preset)
      const given = (props.initialName || '').trim()
      if (given) name.value = given
      return
    }
    // 新建目录只打开本弹窗，由用户点「选择文件夹」，不再自动拉起系统选择器。
    path.value = ''
    name.value = ''
  }
)
</script>

<template>
  <UiDialog
    :show="show"
    :title="title"
    width="30rem"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="emit('update:show', $event)"
  >
    <form class="flex flex-col gap-4" @submit.prevent="confirm">
      <div>
        <span class="text-xs text-[var(--ec-fg-muted)]">文件夹</span>
        <div
          class="mt-1 flex items-center gap-2 rounded-md border border-[var(--ec-border)] px-3 py-2"
        >
          <FolderIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
          <span
            class="min-w-0 flex-1 truncate text-sm"
            :class="path ? 'text-[var(--ec-fg)]' : 'text-[var(--ec-fg-muted)]'"
            :title="path"
          >
            {{ path || '还没有选择文件夹' }}
          </span>
          <button
            v-if="!editing"
            type="button"
            class="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
            @click="chooseFolder"
          >
            {{ chooseLabel }}
          </button>
        </div>
      </div>

      <label class="block">
        <span class="text-xs text-[var(--ec-fg-muted)]">目录名称</span>
        <UiField
          v-model="name"
          class="mt-1"
          :maxlength="40"
          :disabled="isDefault"
          placeholder="目录名称"
        />
        <span v-if="isDefault" class="mt-1 block text-xs text-[var(--ec-fg-muted)]">
          系统默认目录固定显示为「默认目录」。
        </span>
      </label>
    </form>
    <template #footer>
      <UiButton :disabled="saving" @click="emit('update:show', false)">取消</UiButton>
      <UiButton type="primary" :loading="saving" :disabled="!canSave" @click="confirm">
        确定
      </UiButton>
    </template>
  </UiDialog>
</template>
