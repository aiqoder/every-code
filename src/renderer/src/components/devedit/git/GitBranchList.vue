<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { GitBranch, GitWorktree } from '@shared/git'

/**
 * 分支面板：按工作区（git worktree）分组展示，再列出没被任何工作区占用的本地分支，
 * 最后是默认折叠的远程分支。
 *
 * 一个仓库可以挂多个工作区，每个工作区占一条分支；被占用的分支既不能删除也不能改名。
 * 所以这里把「哪个分支在哪个工作区」摆明，并在工作区行上提供移除入口。
 *
 * 新建分支统一走弹窗：点顶部「新建分支」或某行的「基于此分支新建」，
 * 在弹窗里填名字、选基点，一次确认完成，避免在列表顶部长住一个输入框。
 */
const props = defineProps<{
  branches: GitBranch[]
  worktrees: GitWorktree[]
  detached: boolean
  head?: string
  busy?: boolean
}>()

const emit = defineEmits<{
  switch: [name: string]
  create: [name: string, from?: string]
  delete: [name: string]
  rename: [from: string, to: string]
  'remove-worktree': [path: string]
  'prune-worktrees': []
}>()

const showRemote = ref(false)
const renaming = ref('')
const renameTo = ref('')

/** 新建弹窗状态。 */
const creating = ref(false)
const draft = ref('')
/** 新建基点：空串表示当前 HEAD。 */
const base = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

const local = computed(() => props.branches.filter((b) => !b.remote))
const remote = computed(() => props.branches.filter((b) => b.remote))
const currentName = computed(() => local.value.find((b) => b.current)?.name || '')

/** 分支名 → 检出它的工作区，用于在一行里标出「被哪个工作区占用」。 */
const worktreeOfBranch = computed(() => {
  const map = new Map<string, GitWorktree>()
  for (const worktree of props.worktrees) {
    if (worktree.branch) map.set(worktree.branch, worktree)
  }
  return map
})

/** 所有本地分支放在同一个列表里，每行附带它绑定的工作区（如果有）。 */
const branchRows = computed(() =>
  local.value.map((branch) => ({
    branch,
    worktree: worktreeOfBranch.value.get(branch.name) || null
  }))
)

/** 处于 detached HEAD 的工作区没有分支行可挂，单独补在后面。 */
const detachedWorktrees = computed(() => props.worktrees.filter((w) => !w.branch))

/** 目录已消失、只剩登记的工作区，可用 prune 清掉。 */
const prunableCount = computed(() => props.worktrees.filter((w) => w.exists === false).length)

const baseOptions = computed(() => [
  { value: '', label: `当前分支（${currentName.value || props.head || 'HEAD'}）` },
  ...local.value.map((b) => ({ value: b.name, label: b.name })),
  ...remote.value.map((b) => ({ value: b.name, label: b.name }))
])

/** 提交出去的名字：等分支列表里真的出现它，才算成功，再从输入框里清掉。 */
const pendingName = ref('')
watch(
  () => props.branches,
  (list) => {
    const name = pendingName.value
    if (!name) return
    if (list.some((b) => !b.remote && b.name === name)) {
      pendingName.value = ''
      draft.value = ''
    }
  }
)

/** git 不允许出现在分支名里的字符。 */
const BAD_CHARS = '~^:?*[]\\'

/** 本地能做的前置校验，尽量别把明显非法的名字送到 git 才报错。 */
const nameError = computed(() => {
  const name = draft.value.trim()
  if (!name) return ''
  if (/\s/.test(name) || [...name].some((ch) => BAD_CHARS.includes(ch)))
    return '分支名不能包含空格或 ~ ^ : ? * [ ] \\ 等字符'
  if (name.includes('..')) return '分支名不能包含连续的 ..'
  if (name.startsWith('-')) return '分支名不能以 - 开头'
  if (name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock'))
    return '分支名不能以 / 、. 或 .lock 结尾'
  if (name === 'HEAD') return 'HEAD 不是可用的分支名'
  if (local.value.some((b) => b.name === name)) return '已存在同名的本地分支'
  return ''
})

/** 打开新建弹窗：from 是基点，prefill 用于远程分支一键检出时预填名字。 */
function openCreate(from?: string, prefill?: string): void {
  base.value = from || ''
  if (typeof prefill === 'string') draft.value = prefill
  creating.value = true
  void nextTick(() => {
    nameInput.value?.focus()
    nameInput.value?.select()
  })
}

function closeCreate(): void {
  creating.value = false
  base.value = ''
}

function submitCreate(): void {
  const name = draft.value.trim()
  if (!name || nameError.value) return
  pendingName.value = name
  emit('create', name, base.value || undefined)
  creating.value = false
  base.value = ''
}

/** 被工作区占着或已经是当前分支时，点击不切换。 */
function onBranchClick(branch: GitBranch, worktree: GitWorktree | null): void {
  if (branch.current || worktree) return
  emit('switch', branch.name)
}

function startRename(branch: GitBranch): void {
  renaming.value = branch.name
  renameTo.value = branch.name
}

function finishRename(): void {
  const from = renaming.value
  const to = renameTo.value.trim()
  renaming.value = ''
  if (!from || !to || from === to) return
  emit('rename', from, to)
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <div class="flex items-center gap-1.5 border-b border-[var(--ec-border)] px-3 py-2">
      <span class="min-w-0 flex-1 truncate text-[11px] text-[var(--ec-fg-muted)]">
        本地分支 {{ local.length }}
      </span>
      <button
        v-if="prunableCount"
        type="button"
        class="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:opacity-40"
        title="清理目录已删除的工作区登记（git worktree prune）"
        :disabled="busy"
        @click="emit('prune-worktrees')"
      >
        清理失效 {{ prunableCount }}
      </button>
      <button
        type="button"
        class="flex shrink-0 items-center gap-1 rounded-md border border-[var(--ec-border)] px-2 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:border-[var(--ec-accent)] hover:text-[var(--ec-accent)] disabled:opacity-40"
        title="新建分支"
        :disabled="busy"
        @click="openCreate()"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        新建分支
      </button>
    </div>

    <p v-if="detached" class="px-3 py-2 text-[11px] text-[var(--ec-attention,#f5a524)]">
      HEAD 已分离（{{ head || '未知' }}），当前不在任何分支上。
    </p>

    <div class="min-h-0 flex-1 overflow-auto">
      <!-- 所有本地分支一个列表：被工作区检出的行带出「移除工作区」，其余可直接切换 -->
      <ul class="pb-1">
        <li
          v-for="{ branch, worktree } in branchRows"
          :key="branch.name"
          class="group flex items-center gap-1.5 px-3 py-1.5 hover:bg-[var(--ec-canvas-inset)]"
        >
          <span class="w-3 shrink-0 text-[var(--ec-accent)]">{{ branch.current ? '●' : '' }}</span>
          <template v-if="renaming === branch.name && !worktree">
            <input
              v-model="renameTo"
              class="min-w-0 flex-1 rounded border border-[var(--ec-accent)] bg-[var(--ec-canvas-inset)] px-1.5 py-0.5 text-[11px] outline-none"
              @keydown.enter="finishRename"
              @keydown.esc="renaming = ''"
            />
          </template>
          <button
            v-else
            type="button"
            class="min-w-0 flex-1 truncate text-left text-xs"
            :class="branch.current ? 'font-medium' : 'text-[var(--ec-fg)]'"
            :title="branch.subject || branch.name"
            @click="onBranchClick(branch, worktree)"
          >
            {{ branch.name }}
          </button>
          <span
            v-if="worktree?.main"
            class="shrink-0 rounded bg-[var(--ec-canvas-inset)] px-1 py-0.5 text-[9px] text-[var(--ec-fg-muted)]"
            >主工作区</span
          >
          <span
            v-else-if="worktree && worktree.exists === false"
            class="shrink-0 rounded bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] px-1 py-0.5 text-[9px] text-[var(--ec-danger,#e5484d)]"
            >目录已删除</span
          >
          <span v-if="worktree?.locked" class="shrink-0 text-[10px] text-[var(--ec-attention)]"
            >已锁定</span
          >
          <span
            v-if="branch.ahead || branch.behind"
            class="shrink-0 font-mono text-[10px] text-[var(--ec-fg-muted)]"
          >
            <span v-if="branch.ahead">↑{{ branch.ahead }}</span>
            <span v-if="branch.behind">↓{{ branch.behind }}</span>
          </span>

          <!-- 被工作区占着的分支：只能整块移除工作区，不能删/改名 -->
          <span
            v-if="worktree"
            class="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100"
          >
            <button
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-border)] hover:text-[var(--ec-accent)]"
              title="基于此分支新建"
              aria-label="基于此分支新建"
              @click="openCreate(branch.name)"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <circle cx="6" cy="5" r="2.5" />
                <circle cx="6" cy="19" r="2.5" />
                <circle cx="18" cy="9" r="2.5" />
                <path d="M6 7.5v9M18 11.5v1a4 4 0 01-4 4H8.5" />
              </svg>
            </button>
            <button
              v-if="!worktree.main && worktree.exists !== false"
              type="button"
              class="rounded px-1.5 py-0.5 text-[10px] text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] hover:text-[var(--ec-danger,#e5484d)]"
              title="移除这个工作区（目录会被删除，分支随之释放）"
              :disabled="busy"
              @click="emit('remove-worktree', worktree.path)"
            >
              移除
            </button>
          </span>

          <!-- 没被占用的分支：切换 / 基于它新建 / 改名 / 删除 -->
          <span v-else class="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
            <button
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-border)] hover:text-[var(--ec-accent)]"
              title="基于此分支新建"
              aria-label="基于此分支新建"
              @click="openCreate(branch.name)"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <circle cx="6" cy="5" r="2.5" />
                <circle cx="6" cy="19" r="2.5" />
                <circle cx="18" cy="9" r="2.5" />
                <path d="M6 7.5v9M18 11.5v1a4 4 0 01-4 4H8.5" />
              </svg>
            </button>
            <button
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-border)] hover:text-[var(--ec-fg)]"
              title="重命名分支"
              aria-label="重命名分支"
              @click="startRename(branch)"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
              </svg>
            </button>
            <button
              v-if="!branch.current"
              type="button"
              class="rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] hover:text-[var(--ec-danger,#e5484d)]"
              title="删除分支"
              aria-label="删除分支"
              @click="emit('delete', branch.name)"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
              </svg>
            </button>
          </span>
        </li>

        <!-- detached HEAD 的工作区没有分支行，也放进同一个列表 -->
        <li
          v-for="worktree in detachedWorktrees"
          :key="worktree.path"
          class="group flex items-center gap-2 px-3 py-1.5 hover:bg-[var(--ec-canvas-inset)]"
        >
          <span class="w-3 shrink-0" />
          <span
            class="min-w-0 flex-1 truncate text-xs text-[var(--ec-fg-muted)]"
            :title="worktree.path"
          >
            detached @{{ worktree.head || 'HEAD' }}
          </span>
          <span
            v-if="worktree.exists === false"
            class="shrink-0 rounded bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] px-1 py-0.5 text-[9px] text-[var(--ec-danger,#e5484d)]"
            >目录已删除</span
          >
          <button
            v-else
            type="button"
            class="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-[var(--ec-fg-muted)] opacity-0 hover:bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] hover:text-[var(--ec-danger,#e5484d)] group-hover:opacity-100"
            title="移除这个工作区（目录会被删除）"
            :disabled="busy"
            @click="emit('remove-worktree', worktree.path)"
          >
            移除
          </button>
        </li>
      </ul>

      <p
        v-if="!branchRows.length && !detachedWorktrees.length"
        class="px-3 py-4 text-center text-[11px] text-[var(--ec-fg-muted)]"
      >
        还没有本地分支。
      </p>
    </div>

    <div v-if="remote.length" class="border-t border-[var(--ec-border)]">
      <button
        type="button"
        class="flex w-full items-center gap-1 px-3 py-1.5 text-[11px] text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]"
        @click="showRemote = !showRemote"
      >
        <span>{{ showRemote ? '▾' : '▸' }}</span>
        远程分支 {{ remote.length }}
      </button>
      <ul v-if="showRemote" class="max-h-40 overflow-auto">
        <li
          v-for="branch in remote"
          :key="branch.name"
          class="group flex items-center gap-2 px-3 py-1 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)]"
        >
          <span class="min-w-0 flex-1 truncate" :title="branch.name">{{ branch.name }}</span>
          <span class="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
            <button
              type="button"
              class="rounded p-1 hover:bg-[var(--ec-border)] hover:text-[var(--ec-accent)]"
              title="检出为本地分支"
              aria-label="检出为本地分支"
              @click="openCreate(branch.name, branch.name.replace(/^.*\//, ''))"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M12 3v12M7 10l5 5 5-5M4 21h16" />
              </svg>
            </button>
          </span>
        </li>
      </ul>
    </div>

    <!-- 新建分支弹窗：名字 + 基点 + 一次确认 -->
    <Teleport to="body">
      <div
        v-if="creating"
        class="fixed inset-0 z-[95] flex items-center justify-center bg-[var(--ec-overlay)] p-6"
        @click.self="closeCreate"
      >
        <div
          class="w-full max-w-sm overflow-hidden rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] text-[var(--ec-fg)] shadow-2xl"
          @keydown.esc.stop="closeCreate"
        >
          <div class="border-b border-[var(--ec-border)] px-4 py-3">
            <p class="text-sm font-semibold">新建分支</p>
            <p class="mt-0.5 text-[11px] text-[var(--ec-fg-muted)]">
              创建后会自动切换过去，工作区改动会一起带到新分支。
            </p>
          </div>

          <div class="space-y-3 px-4 py-3">
            <label class="block space-y-1">
              <span class="text-[11px] text-[var(--ec-fg-muted)]">分支名</span>
              <input
                ref="nameInput"
                v-model="draft"
                class="w-full rounded-md border px-2.5 py-1.5 text-xs outline-none placeholder:text-[var(--ec-fg-muted)]"
                :class="
                  nameError
                    ? 'border-[var(--ec-danger)]'
                    : 'border-[var(--ec-border)] focus:border-[var(--ec-accent)]'
                "
                :style="{ background: 'var(--ec-canvas-inset)' }"
                placeholder="例如 feature/xxx"
                spellcheck="false"
                @keydown.enter.prevent="submitCreate"
              />
              <span v-if="nameError" class="block text-[11px] text-[var(--ec-danger)]">{{
                nameError
              }}</span>
            </label>

            <label class="block space-y-1">
              <span class="text-[11px] text-[var(--ec-fg-muted)]">基于</span>
              <select
                v-model="base"
                class="w-full rounded-md border border-[var(--ec-border)] px-2 py-1.5 text-xs text-[var(--ec-fg)] outline-none focus:border-[var(--ec-accent)]"
                :style="{ background: 'var(--ec-canvas-inset)' }"
              >
                <option v-for="option in baseOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </label>
          </div>

          <div
            class="flex items-center justify-end gap-2 border-t border-[var(--ec-border)] px-4 py-3"
          >
            <button
              type="button"
              class="rounded-md px-3 py-1.5 text-xs text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
              @click="closeCreate"
            >
              取消
            </button>
            <button
              type="button"
              class="rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-40"
              :style="{
                background: 'var(--ec-accent)',
                color: 'var(--ec-on-accent)'
              }"
              :disabled="!draft.trim() || !!nameError || busy"
              @click="submitCreate"
            >
              创建并切换
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
