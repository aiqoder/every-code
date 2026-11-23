<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { GitBranch } from '@shared/git'

/**
 * 拉取弹窗：明确选择「从哪个远端的哪条分支拉」+ 合并策略。
 *
 * 不选分支时走上游配置（git pull <remote>），选了分支就是
 * `git pull <remote> <branch>`，把那条远程分支合到当前分支。
 */
const props = defineProps<{
  visible: boolean
  remotes: string[]
  branches: GitBranch[]
  upstream?: string
  currentBranch?: string
  busy?: boolean
}>()

const emit = defineEmits<{
  close: []
  confirm: [payload: { remote: string; branch?: string; strategy: 'ff-only' | 'merge' | 'rebase' }]
}>()

type Strategy = 'ff-only' | 'merge' | 'rebase'

const STRATEGIES: { value: Strategy; label: string; hint: string }[] = [
  { value: 'ff-only', label: '仅快进', hint: '本地落后就快进，有分叉直接失败，最安全' },
  { value: 'merge', label: '合并', hint: '有分叉时生成一个合并提交' },
  { value: 'rebase', label: '变基', hint: '把本地提交挪到远端之后，历史保持线性' }
]

const remote = ref('')
const branch = ref('')
const strategy = ref<Strategy>('ff-only')
const remoteEl = ref<HTMLSelectElement | null>(null)

/** 上游形如 origin/main；拆成远端名和分支名。 */
const upstreamPair = computed(() => {
  const text = props.upstream || ''
  const index = text.indexOf('/')
  if (index <= 0) return null
  return { remote: text.slice(0, index), branch: text.slice(index + 1) }
})

const branchOptions = computed(() => {
  const prefix = remote.value ? `${remote.value}/` : ''
  const list = props.branches
    .filter((b) => b.remote && (!prefix || b.name.startsWith(prefix)))
    .map((b) => (prefix ? b.name.slice(prefix.length) : b.name))
    .filter((name) => name && !name.endsWith('/HEAD'))
  const follow = props.upstream ? `跟随上游（${props.upstream}）` : '跟随上游（未设置）'
  return [{ value: '', label: follow }, ...list.map((name) => ({ value: name, label: name }))]
})

watch(
  () => props.visible,
  async (visible) => {
    if (!visible) return
    const pair = upstreamPair.value
    remote.value = pair?.remote || props.remotes[0] || ''
    branch.value = pair ? pair.branch : ''
    strategy.value = 'ff-only'
    await nextTick()
    remoteEl.value?.focus()
  }
)

/** 切远端时，原来选的分支不属于新远端就退回「跟随上游」。 */
watch(remote, () => {
  if (!branch.value) return
  const still = branchOptions.value.some((option) => option.value === branch.value)
  if (!still) branch.value = ''
})

function submit(): void {
  if (!remote.value) return
  emit('confirm', {
    remote: remote.value,
    branch: branch.value || undefined,
    strategy: strategy.value
  })
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="fixed inset-0 z-[95] flex items-center justify-center bg-[var(--ec-overlay)] p-6"
      @click.self="emit('close')"
    >
      <div
        class="w-full max-w-md overflow-hidden rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] text-[var(--ec-fg)] shadow-2xl"
        @keydown.esc.stop="emit('close')"
        @keydown.enter.prevent="submit"
      >
        <div class="border-b border-[var(--ec-border)] px-4 py-3">
          <p class="text-sm font-semibold">拉取</p>
          <p class="mt-0.5 text-[11px] text-[var(--ec-fg-muted)]">
            选择从哪条远端分支拉取到当前的
            <span class="font-mono">{{ currentBranch || 'HEAD' }}</span>
            分支。
          </p>
        </div>

        <div class="space-y-3 px-4 py-3">
          <div class="flex items-center gap-2">
            <label class="w-12 shrink-0 text-[11px] text-[var(--ec-fg-muted)]">来源</label>
            <select
              ref="remoteEl"
              v-model="remote"
              class="w-28 shrink-0 rounded-md border border-[var(--ec-border)] px-2 py-1.5 text-xs outline-none focus:border-[var(--ec-accent)]"
              :style="{ background: 'var(--ec-canvas-inset)' }"
            >
              <option v-for="name in remotes" :key="name" :value="name">{{ name }}</option>
            </select>
            <select
              v-model="branch"
              class="min-w-0 flex-1 rounded-md border border-[var(--ec-border)] px-2 py-1.5 text-xs outline-none focus:border-[var(--ec-accent)]"
              :style="{ background: 'var(--ec-canvas-inset)' }"
            >
              <option v-for="option in branchOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </div>

          <div class="space-y-1">
            <label class="text-[11px] text-[var(--ec-fg-muted)]">策略</label>
            <div class="space-y-0.5">
              <label
                v-for="item in STRATEGIES"
                :key="item.value"
                class="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--ec-canvas-inset)]"
              >
                <input
                  v-model="strategy"
                  type="radio"
                  :value="item.value"
                  class="mt-0.5 accent-[var(--ec-accent)]"
                />
                <span class="min-w-0">
                  <span class="block text-xs">{{ item.label }}</span>
                  <span class="block text-[10px] text-[var(--ec-fg-muted)]">{{ item.hint }}</span>
                </span>
              </label>
            </div>
          </div>

          <p
            class="rounded-md bg-[var(--ec-canvas-inset)] px-2 py-1.5 text-[10px] leading-relaxed text-[var(--ec-fg-muted)]"
          >
            将执行
            <code class="font-mono"
              >git pull
              {{
                strategy === 'merge'
                  ? '--no-rebase'
                  : strategy === 'rebase'
                    ? '--rebase'
                    : '--ff-only'
              }}
              {{ remote }}{{ branch ? ` ${branch}` : '' }}</code
            >
          </p>
        </div>

        <div
          class="flex items-center justify-end gap-2 border-t border-[var(--ec-border)] px-4 py-3"
        >
          <button
            type="button"
            class="rounded-md px-3 py-1.5 text-xs text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            @click="emit('close')"
          >
            取消
          </button>
          <button
            type="button"
            class="rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-40"
            :style="{ background: 'var(--ec-accent)', color: 'var(--ec-on-accent)' }"
            :disabled="!remote || busy"
            @click="submit"
          >
            拉取
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
