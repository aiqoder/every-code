<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { onClickOutside } from '@vueuse/core'
import { useAnchoredPop } from '@/components/ui/useAnchoredPop'
import {
  formatDue,
  nextOccurrence,
  repeatLabel,
  type RepeatRule,
  type RepeatType
} from '@shared/todo'

/**
 * 重复规则选择：每天 / 工作日 / 每周（多选星期）/ 每月（几号）。
 * 只负责产出规则，下一次什么时候由父组件用 nextOccurrence 预览。
 */
const props = defineProps<{
  modelValue: RepeatRule
  dueAt: string | null
}>()

const emit = defineEmits<{ 'update:modelValue': [value: RepeatRule] }>()

const open = ref(false)
const triggerRef = ref<HTMLElement | null>(null)
const popRef = ref<HTMLElement | null>(null)
const { style: popStyle, prepare } = useAnchoredPop(open, triggerRef, popRef, () => false, {
  maxWidth: 320
})

onClickOutside(
  triggerRef,
  () => {
    open.value = false
  },
  { ignore: [popRef] }
)

const options: Array<{ value: RepeatType; label: string }> = [
  { value: 'none', label: '不重复' },
  { value: 'daily', label: '每天' },
  { value: 'workday', label: '工作日' },
  { value: 'weekly', label: '每周' },
  { value: 'monthly', label: '每月' }
]

const weekdays = [
  { value: 1, label: '一' },
  { value: 2, label: '二' },
  { value: 3, label: '三' },
  { value: 4, label: '四' },
  { value: 5, label: '五' },
  { value: 6, label: '六' },
  { value: 7, label: '日' }
]

const label = computed(() => repeatLabel(props.modelValue))

/** 预览下一次：拿当前 due 作基准，按 now 往后推。 */
const preview = computed(() => {
  if (props.modelValue.type === 'none' || !props.dueAt) return ''
  const from = new Date(props.dueAt)
  if (Number.isNaN(from.getTime())) return ''
  const next = nextOccurrence(props.modelValue, from, new Date())
  return formatDue(next.toISOString())
})

function openPop(): void {
  open.value = true
  prepare()
  void nextTick(() => prepare())
}

function pick(type: RepeatType): void {
  if (type === 'weekly' && props.modelValue.weekdays.length === 0) {
    emit('update:modelValue', { ...props.modelValue, type, weekdays: [1] })
    return
  }
  if (type === 'monthly' && !props.modelValue.monthDay) {
    const due = props.dueAt ? new Date(props.dueAt) : new Date()
    emit('update:modelValue', {
      ...props.modelValue,
      type,
      monthDay: Number.isNaN(due.getTime()) ? 1 : due.getDate()
    })
    return
  }
  emit('update:modelValue', { ...props.modelValue, type })
  if (type !== 'weekly' && type !== 'monthly') open.value = false
}

function toggleWeekday(day: number): void {
  const current = new Set(props.modelValue.weekdays)
  if (current.has(day)) current.delete(day)
  else current.add(day)
  if (current.size === 0) current.add(day)
  emit('update:modelValue', {
    ...props.modelValue,
    type: 'weekly',
    weekdays: Array.from(current).sort((a, b) => a - b)
  })
}

function setMonthDay(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  const day = Number.isInteger(value) && value >= 1 && value <= 31 ? value : 1
  emit('update:modelValue', { ...props.modelValue, type: 'monthly', monthDay: day })
}
</script>

<template>
  <div class="min-w-0">
    <button
      ref="triggerRef"
      type="button"
      class="flex h-8 w-full items-center gap-1.5 rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2.5 text-xs text-[var(--ec-fg)]"
      title="设置重复规则"
      @click="openPop"
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        class="shrink-0 text-[var(--ec-fg-muted)]"
      >
        <path d="M4 9a8 8 0 0 1 14-4M20 15a8 8 0 0 1-14 4" />
        <path d="M18 3v4h-4M6 21v-4h4" />
      </svg>
      <span class="min-w-0 flex-1 truncate text-left">{{ label }}</span>
      <span class="shrink-0 text-[var(--ec-fg-muted)]">▾</span>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="popRef"
        class="rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] p-2 text-xs shadow-2xl"
        :style="popStyle"
      >
        <div class="flex flex-col">
          <button
            v-for="option in options"
            :key="option.value"
            type="button"
            class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--ec-canvas-inset)]"
            :class="
              modelValue.type === option.value ? 'text-[var(--ec-accent)]' : 'text-[var(--ec-fg)]'
            "
            @click="pick(option.value)"
          >
            <span class="w-3 text-center">{{ modelValue.type === option.value ? '✓' : '' }}</span>
            {{ option.label }}
          </button>
        </div>

        <div
          v-if="modelValue.type === 'weekly'"
          class="mt-1 flex flex-wrap gap-1 border-t border-[var(--ec-border)] px-1 pt-2"
        >
          <button
            v-for="day in weekdays"
            :key="day.value"
            type="button"
            class="h-6 w-6 rounded-full text-[11px]"
            :class="
              modelValue.weekdays.includes(day.value)
                ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                : 'bg-[var(--ec-canvas-inset)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
            "
            @click="toggleWeekday(day.value)"
          >
            {{ day.label }}
          </button>
        </div>

        <div
          v-if="modelValue.type === 'monthly'"
          class="mt-1 flex items-center gap-2 border-t border-[var(--ec-border)] px-1 pt-2"
        >
          <span class="text-[var(--ec-fg-muted)]">每月</span>
          <input
            :value="modelValue.monthDay ?? 1"
            type="number"
            min="1"
            max="31"
            class="h-7 w-14 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-1.5 text-center text-xs text-[var(--ec-fg)] outline-none"
            @change="setMonthDay"
          />
          <span class="text-[var(--ec-fg-muted)]">日</span>
        </div>

        <p
          v-if="preview"
          class="mt-2 border-t border-[var(--ec-border)] px-1 pt-1.5 text-[11px] text-[var(--ec-fg-muted)]"
        >
          下次：{{ preview }}
        </p>
      </div>
    </Teleport>
  </div>
</template>
