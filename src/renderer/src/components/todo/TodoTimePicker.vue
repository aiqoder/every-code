<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import { useAnchoredPop } from '@/components/ui/useAnchoredPop'
import { formatDue } from '@shared/todo'

/**
 * 截止时间选择：按钮 + 锚定浮层。
 * 浮层是内部封装的日历 + 时分选择，不依赖浏览器原生 date/time 控件：
 * 点选日期、按 5 分钟粒度选时分，改动立即写回 ISO。
 */
const props = defineProps<{
  modelValue: string | null
  placeholder?: string
  disabled?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const MINUTES = ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55']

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

const selectedDate = ref('')
const selectedHour = ref(18)
const selectedMinute = ref(0)
const viewYear = ref(new Date().getFullYear())
const viewMonth = ref(new Date().getMonth())

const label = computed(() => {
  if (!props.modelValue) return props.placeholder || '无截止'
  return formatDue(props.modelValue)
})

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function ymd(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function toParts(value: string | null): { date: string; hour: number; minute: number } {
  const parsed = value ? new Date(value) : null
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return { date: '', hour: 18, minute: 0 }
  }
  return { date: ymd(parsed), hour: parsed.getHours(), minute: parsed.getMinutes() }
}

watch(
  () => props.modelValue,
  (value) => {
    if (open.value) return
    const parts = toParts(value)
    selectedDate.value = parts.date
    selectedHour.value = parts.hour
    selectedMinute.value = parts.minute
  },
  { immediate: true }
)

interface Cell {
  key: string
  date: string
  day: number
  inMonth: boolean
  today: boolean
}

const cells = computed<Cell[]>(() => {
  const first = new Date(viewYear.value, viewMonth.value, 1)
  const offset = (first.getDay() + 6) % 7 // 周一为一周起点
  const start = new Date(viewYear.value, viewMonth.value, 1 - offset)
  const today = ymd(new Date())
  return Array.from({ length: 42 }, (_unused, index) => {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
    const text = ymd(date)
    return {
      key: text,
      date: text,
      day: date.getDate(),
      inMonth: date.getMonth() === viewMonth.value,
      today: text === today
    }
  })
})

const monthLabel = computed(() => `${viewYear.value} 年 ${viewMonth.value + 1} 月`)

function openPop(): void {
  if (props.disabled) return
  const parts = toParts(props.modelValue)
  selectedDate.value = parts.date
  selectedHour.value = parts.hour
  selectedMinute.value = parts.minute
  const anchor = parts.date ? new Date(parts.date) : new Date()
  if (!Number.isNaN(anchor.getTime())) {
    viewYear.value = anchor.getFullYear()
    viewMonth.value = anchor.getMonth()
  }
  open.value = true
  prepare()
  void nextTick(() => prepare())
}

function shiftMonth(delta: number): void {
  const next = new Date(viewYear.value, viewMonth.value + delta, 1)
  viewYear.value = next.getFullYear()
  viewMonth.value = next.getMonth()
}

function commit(): void {
  if (!selectedDate.value) {
    emit('update:modelValue', null)
    return
  }
  const [year, month, day] = selectedDate.value.split('-').map(Number)
  if (!year || !month || !day) return
  const date = new Date(year, month - 1, day, selectedHour.value, selectedMinute.value, 0, 0)
  emit('update:modelValue', Number.isNaN(date.getTime()) ? null : date.toISOString())
}

function pickDate(cell: Cell): void {
  selectedDate.value = cell.date
  if (!cell.inMonth) {
    const anchor = new Date(cell.date)
    viewYear.value = anchor.getFullYear()
    viewMonth.value = anchor.getMonth()
  }
  commit()
}

function pickHour(hour: number): void {
  selectedHour.value = hour
  if (!selectedDate.value) selectedDate.value = ymd(new Date())
  commit()
}

function pickMinute(minute: string): void {
  selectedMinute.value = Number(minute)
  if (!selectedDate.value) selectedDate.value = ymd(new Date())
  commit()
}

function applyQuick(kind: 'today' | 'tomorrow' | 'friday'): void {
  const target = new Date()
  if (kind === 'tomorrow') {
    target.setDate(target.getDate() + 1)
    target.setHours(9, 0, 0, 0)
  } else if (kind === 'today') {
    target.setHours(18, 0, 0, 0)
  } else {
    const diff = (5 - (target.getDay() === 0 ? 7 : target.getDay()) + 7) % 7
    target.setDate(target.getDate() + (diff === 0 ? 7 : diff))
    target.setHours(18, 0, 0, 0)
  }
  selectedDate.value = ymd(target)
  selectedHour.value = target.getHours()
  selectedMinute.value = target.getMinutes()
  viewYear.value = target.getFullYear()
  viewMonth.value = target.getMonth()
  commit()
  open.value = false
}

function clearDue(): void {
  selectedDate.value = ''
  emit('update:modelValue', null)
  open.value = false
}
</script>

<template>
  <div class="min-w-0">
    <button
      ref="triggerRef"
      type="button"
      class="flex h-8 w-full items-center gap-1.5 rounded-lg border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2.5 text-xs text-[var(--ec-fg)] disabled:opacity-50"
      :disabled="disabled"
      :title="modelValue ? '修改截止时间' : '设置截止时间'"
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
        <rect x="3" y="5" width="18" height="16" rx="3" />
        <path d="M8 3v4M16 3v4M3 11h18" />
      </svg>
      <span class="min-w-0 flex-1 truncate text-left">{{ label }}</span>
      <span v-if="modelValue" class="shrink-0 text-[var(--ec-fg-muted)]">▾</span>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="popRef"
        class="w-[272px] rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] p-2.5 text-xs shadow-2xl"
        :style="popStyle"
      >
        <div class="flex items-center justify-between px-1">
          <button
            type="button"
            class="flex h-6 w-6 items-center justify-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            title="上个月"
            @click="shiftMonth(-1)"
          >
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M15 6l-6 6 6 6" />
            </svg>
          </button>
          <span class="text-[11px] font-medium text-[var(--ec-fg)]">{{ monthLabel }}</span>
          <button
            type="button"
            class="flex h-6 w-6 items-center justify-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            title="下个月"
            @click="shiftMonth(1)"
          >
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>

        <div
          class="mt-1 grid grid-cols-7 gap-0.5 text-center text-[10px] text-[var(--ec-fg-muted)]"
        >
          <span v-for="weekday in WEEKDAYS" :key="weekday" class="py-1">{{ weekday }}</span>
        </div>
        <div class="grid grid-cols-7 gap-0.5">
          <button
            v-for="cell in cells"
            :key="cell.key"
            type="button"
            class="flex h-7 items-center justify-center rounded-md text-[11px] transition-colors"
            :class="[
              cell.date === selectedDate
                ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                : cell.inMonth
                  ? 'text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]'
                  : 'text-[var(--ec-fg-muted)] opacity-60 hover:bg-[var(--ec-canvas-inset)]',
              cell.today && cell.date !== selectedDate
                ? 'font-semibold text-[var(--ec-accent)]'
                : ''
            ]"
            @click="pickDate(cell)"
          >
            {{ cell.day }}
          </button>
        </div>

        <div class="mt-2 border-t border-[var(--ec-border)] pt-2">
          <div
            class="mb-1 flex items-center justify-between px-0.5 text-[10px] text-[var(--ec-fg-muted)]"
          >
            <span>时间</span>
            <span class="tabular-nums text-[var(--ec-fg)]">
              {{ pad(selectedHour) }}:{{ pad(selectedMinute) }}
            </span>
          </div>
          <div class="grid grid-cols-6 gap-1">
            <button
              v-for="hour in 24"
              :key="hour - 1"
              type="button"
              class="h-6 rounded-md text-[11px]"
              :class="
                selectedHour === hour - 1
                  ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                  : 'bg-[var(--ec-canvas-inset)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
              "
              @click="pickHour(hour - 1)"
            >
              {{ pad(hour - 1) }}
            </button>
          </div>
          <div class="mt-1 grid grid-cols-6 gap-1">
            <button
              v-for="minute in MINUTES"
              :key="minute"
              type="button"
              class="h-6 rounded-md text-[11px]"
              :class="
                pad(selectedMinute) === minute
                  ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                  : 'bg-[var(--ec-canvas-inset)] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
              "
              @click="pickMinute(minute)"
            >
              {{ minute }}
            </button>
          </div>
        </div>

        <div
          class="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[var(--ec-border)] pt-2"
        >
          <button
            type="button"
            class="rounded-md bg-[var(--ec-canvas-inset)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
            @click="applyQuick('today')"
          >
            今天 18:00
          </button>
          <button
            type="button"
            class="rounded-md bg-[var(--ec-canvas-inset)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
            @click="applyQuick('tomorrow')"
          >
            明天 9:00
          </button>
          <button
            type="button"
            class="rounded-md bg-[var(--ec-canvas-inset)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
            @click="applyQuick('friday')"
          >
            本周五
          </button>
          <button
            v-if="modelValue"
            type="button"
            class="ml-auto rounded-md px-2 py-1 text-[11px] text-[var(--ec-danger)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)]"
            @click="clearDue"
          >
            清除
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
