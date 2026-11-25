<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useMessage } from '@/components/ui/feedback'

/**
 * 从 Claude Code / OpenCode 导入技能到能力中心。
 * 打开时扫描本机对应技能目录列出候选，勾选后逐个复制进能力中心总目录。
 */

type ExternalSource = 'claude' | 'opencode'

interface ExternalEntry {
  name: string
  path: string
  description: string
}

const props = defineProps<{
  show: boolean
  source: ExternalSource
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  imported: [count: number]
}>()

const SOURCE_LABELS: Record<ExternalSource, string> = {
  claude: 'Claude Code',
  opencode: 'OpenCode'
}

const ROOT_HINTS: Record<ExternalSource, string> = {
  claude: '~/.claude/skills',
  opencode: '~/.config/opencode/skill'
}

const message = useMessage()

const loading = ref(false)
const failed = ref(false)
const busy = ref(false)
const entries = ref<ExternalEntry[]>([])
const checked = ref<Set<string>>(new Set())
const progress = ref('')

const label = computed(() => SOURCE_LABELS[props.source])
const checkedList = computed(() => entries.value.filter((item) => checked.value.has(item.name)))
const allChecked = computed(
  () => entries.value.length > 0 && checkedList.value.length === entries.value.length
)

watch(
  () => [props.show, props.source] as const,
  ([show]) => {
    if (show) void load()
  },
  { immediate: true }
)

async function load(): Promise<void> {
  loading.value = true
  failed.value = false
  checked.value = new Set()
  entries.value = []
  try {
    const api = window.api?.capability
    if (!api?.listExternalSkills) throw new Error('能力中心只能在桌面端使用')
    const raw = (await api.listExternalSkills(props.source)) as unknown[]
    entries.value = (Array.isArray(raw) ? raw : []).map((item) => {
      const data = (item ?? {}) as Record<string, unknown>
      return {
        name: typeof data.name === 'string' ? data.name : '',
        path: typeof data.path === 'string' ? data.path : '',
        description: typeof data.description === 'string' ? data.description : ''
      }
    })
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

function toggle(name: string): void {
  const next = new Set(checked.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  checked.value = next
}

function toggleAll(): void {
  checked.value = allChecked.value ? new Set() : new Set(entries.value.map((item) => item.name))
}

async function onConfirm(): Promise<void> {
  if (!checkedList.value.length || busy.value) return
  busy.value = true
  let success = 0
  try {
    for (let i = 0; i < checkedList.value.length; i += 1) {
      const entry = checkedList.value[i]
      progress.value = `正在导入「${entry.name}」（${i + 1}/${checkedList.value.length}）…`
      try {
        await window.api?.capability?.importExternalSkill?.(props.source, entry.name)
        success += 1
      } catch (err) {
        message.error(`导入「${entry.name}」失败：${err instanceof Error ? err.message : '未知错误'}`)
      }
    }
    if (success > 0) {
      message.success(`已从${label.value}导入 ${success} 个技能`)
      emit('imported', success)
      emit('update:show', false)
    }
  } finally {
    busy.value = false
    progress.value = ''
  }
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="`从${label}导入技能`"
    width="560px"
    @update:show="emit('update:show', $event)"
  >
    <p class="mb-3 text-xs leading-5 text-[var(--ec-fg-muted)]">
      扫描本机 <span class="font-mono">{{ ROOT_HINTS[source] }}</span> 目录，勾选要导入的技能；
      每个技能会复制进能力中心，其他智能体可以直接勾选。
    </p>

    <p v-if="loading" class="py-6 text-center text-xs text-[var(--ec-fg-muted)]">
      正在扫描{{ label }}技能目录…
    </p>
    <p v-else-if="failed" class="py-6 text-center text-xs text-[var(--ec-danger)]">
      扫描失败，<button type="button" class="underline" @click="load">重试</button>
    </p>
    <template v-else-if="entries.length">
      <div class="mb-2 flex items-center justify-between">
        <label class="flex items-center gap-2 text-xs text-[var(--ec-fg)]">
          <input type="checkbox" :checked="allChecked" @change="toggleAll" />
          全选
        </label>
        <span class="text-xs text-[var(--ec-fg-muted)]">
          已选 {{ checkedList.length }} / {{ entries.length }}
        </span>
      </div>
      <div class="max-h-[320px] overflow-auto rounded-md border border-[var(--ec-border)]">
        <button
          v-for="entry in entries"
          :key="entry.path || entry.name"
          type="button"
          class="flex w-full items-start gap-2 border-b border-[var(--ec-border)] px-3 py-2 text-left last:border-b-0 hover:bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)]"
          :class="{ 'bg-[color-mix(in_srgb,var(--ec-fg)_6%,transparent)]': checked.has(entry.name) }"
          @click="toggle(entry.name)"
        >
          <input
            type="checkbox"
            class="mt-0.5"
            :checked="checked.has(entry.name)"
            @click.stop
            @change="toggle(entry.name)"
          />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">{{ entry.name }}</span>
            <span
              v-if="entry.description"
              class="line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]"
            >
              {{ entry.description }}
            </span>
            <span class="block truncate font-mono text-[11px] text-[var(--ec-fg-muted)]">
              {{ entry.path }}
            </span>
          </span>
        </button>
      </div>
    </template>
    <p v-else class="py-6 text-center text-xs text-[var(--ec-fg-muted)]">
      没有在本机{{ label }}技能目录里找到技能
    </p>

    <div class="mt-4 flex items-center justify-end gap-2">
      <span v-if="progress" class="mr-auto text-xs text-[var(--ec-attention)]">
        {{ progress }}
      </span>
      <UiButton size="small" :disabled="busy" @click="emit('update:show', false)">取消</UiButton>
      <UiButton size="small" type="primary" :disabled="!checkedList.length || busy" @click="onConfirm">
        导入所选
      </UiButton>
    </div>
  </UiDialog>
</template>
