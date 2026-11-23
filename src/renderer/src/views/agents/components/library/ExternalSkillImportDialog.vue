<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useMessage } from '@/components/ui/feedback'
import {
  importExternalSkill,
  listExternalSkills,
  type ExternalSkillEntry,
  type ExternalSkillSource,
  type ImportSkillResult
} from '@/api/library'

/**
 * 从 Claude Code / OpenCode 导入技能的选择面板。
 * 打开时扫描本机技能目录列出候选，用户勾选后逐个导入为服务端技能。
 */

const props = defineProps<{
  show: boolean
  source: ExternalSkillSource
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  imported: [result: ImportSkillResult]
}>()

const message = useMessage()

const loading = ref(false)
const failed = ref(false)
const busy = ref(false)
const entries = ref<ExternalSkillEntry[]>([])
const checked = ref<Set<string>>(new Set())
const progress = ref('')

const SOURCE_LABELS: Record<ExternalSkillSource, string> = {
  claude: 'Claude Code',
  opencode: 'OpenCode'
}

const label = computed(() => SOURCE_LABELS[props.source])

const checkedList = computed(() => entries.value.filter((item) => checked.value.has(item.name)))

const allChecked = computed(
  () => entries.value.length > 0 && checkedList.value.length === entries.value.length
)

// 面板由父组件用 v-if 挂载，挂载时 show 已经是 true：
// 只监听变化会错过首次打开，必须立即扫描一次。
watch(
  () => props.show,
  (show) => {
    if (show) void load()
  },
  { immediate: true }
)

// 在同一面板里切换来源（claude ↔ opencode）时 show 不变，按 source 重新扫描。
watch(
  () => props.source,
  () => {
    if (props.show) void load()
  }
)

async function load(): Promise<void> {
  loading.value = true
  failed.value = false
  checked.value = new Set()
  try {
    entries.value = await listExternalSkills(props.source)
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
  let last: ImportSkillResult | null = null
  try {
    for (let i = 0; i < checkedList.value.length; i += 1) {
      const entry = checkedList.value[i]
      progress.value = `正在导入「${entry.name}」（${i + 1}/${checkedList.value.length}）…`
      try {
        last = await importExternalSkill(props.source, entry)
        success += 1
      } catch (err) {
        message.error(
          `导入「${entry.name}」失败：${err instanceof Error ? err.message : '未知错误'}`
        )
      }
    }
    if (success > 0) {
      message.success(`已从${label.value}导入 ${success} 个技能`)
      if (last) emit('imported', last)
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
      扫描本机
      <span class="font-mono">
        {{ source === 'claude' ? '~/.claude/skills' : '~/.config/opencode/skill' }}
      </span>
      目录，勾选要导入的技能；每个技能会作为一条服务端技能导入。
    </p>

    <p v-if="loading" class="py-6 text-center text-xs text-[var(--ec-fg-muted)]">
      正在扫描{{ label }}技能目录…
    </p>
    <p v-else-if="failed" class="py-6 text-center text-xs text-[var(--ec-danger)]">
      扫描失败，
      <button type="button" class="underline" @click="load">重试</button>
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
          :key="entry.path"
          type="button"
          class="flex w-full items-start gap-2 border-b border-[var(--ec-border)] px-3 py-2 text-left last:border-b-0 hover:bg-[var(--surface-hover)]"
          :class="{ 'bg-[var(--surface-hover)]': checked.has(entry.name) }"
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
      <UiButton
        size="small"
        type="primary"
        :disabled="!checkedList.length || busy"
        @click="onConfirm"
      >
        导入所选
      </UiButton>
    </div>
  </UiDialog>
</template>
