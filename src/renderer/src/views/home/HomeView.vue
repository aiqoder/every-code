<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import UiButton from '@/components/ui/UiButton.vue'
import WorkspaceEditorDialog from '@/components/WorkspaceEditorDialog.vue'
import { type Workspace } from '@/api/workspaces'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import ChevronRightIcon from '@/components/icons/ChevronRightIcon.vue'

const router = useRouter()
const session = useSessionStore()
const store = useWorkspaceStore()

const editorOpen = ref(false)
const editing = ref<Workspace | null>(null)
/** 首帧尚未发起加载时也按加载中展示，避免闪一下空状态。 */
const booted = ref(false)

/** 分组列表：每行一个分组，附带目录数。 */
const groups = computed(() =>
  store.items.map((item) => ({
    id: item.id,
    name: item.name || `分组 #${item.id}`,
    count: store.directories(item.id).length
  }))
)
/** 未分组目录：存在时追加一行「未分组」入口。 */
const ungrouped = computed(() => store.ungroupedDirectories())
const busy = computed(() => !booted.value || store.loading)
const hasAny = computed(() => groups.value.length > 0 || ungrouped.value.length > 0)
const isEmpty = computed(() => booted.value && !store.loading && !store.error && !hasAny.value)

onMounted(async () => {
  // 布局层已完成首轮加载/迁移时直接用结果，避免重复请求把迁移错误冲掉。
  if (!store.items.length && !store.error) {
    await store.load().catch(() => undefined)
  }
  booted.value = true
})

// 登录、切换账号或更换服务器后重新拉取分组列表（apiKey/apiBase 变化都要跟上）。
watch(
  () => [session.loggedIn, session.apiBase, session.apiKey] as const,
  ([loggedIn]) => {
    // 旧账号编辑中的分组不能带到新账号上。
    editorOpen.value = false
    editing.value = null
    if (!loggedIn) {
      booted.value = true
      return
    }
    booted.value = false
    void store
      .load()
      .catch(() => undefined)
      .finally(() => {
        booted.value = true
      })
  }
)

function openCreate(): void {
  editing.value = null
  editorOpen.value = true
}

function openEdit(id: number): void {
  editing.value = store.items.find((item) => item.id === id) || null
  editorOpen.value = true
}

function enter(id: number): void {
  void router.push({ name: 'chat', query: { workspaceId: String(id) } })
}

/** 未分组作用域：无 workspaceId 的 /chat，用 ungrouped=1 明确不继承来源分组。 */
function enterUngrouped(): void {
  void router.push({ name: 'chat', query: { ungrouped: '1' } })
}

/**
 * 重试：先补做旧目录迁移（幂等，已迁移过会直接返回），成功后再拉一次列表。
 * 迁移失败时保留迁移错误，不再用普通 load 把它清掉。
 */
async function retry(): Promise<void> {
  booted.value = false
  if (!session.loggedIn) {
    await store.load().catch(() => undefined)
    booted.value = true
    return
  }
  try {
    await store.importLegacy()
  } catch (err) {
    store.error = err instanceof Error ? err.message : '迁移旧目录失败'
    booted.value = true
    return
  }
  await store.load().catch(() => undefined)
  booted.value = true
}

function onCreated(workspace: Workspace): void {
  enter(workspace.id)
}
</script>

<template>
  <main class="flex h-full min-h-0 flex-col overflow-auto">
    <div class="mx-auto w-full max-w-3xl px-6 py-8 md:px-10">
      <header class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">分组</h1>
          <p class="mt-1.5 text-sm text-[var(--ec-fg-muted)]">
            分组只是目录的容器，每个分组有独立的对话和任务。不属于任何分组的目录会平铺显示。
          </p>
        </div>
        <UiButton type="primary" :disabled="!session.loggedIn" @click="openCreate">
          <PlusIcon class="h-4 w-4" />
          <span>新建分组</span>
        </UiButton>
      </header>

      <!-- 迁移残留提示：非阻塞，数据已按要求保留，只是告知用户还有旧记录未认领 -->
      <div
        v-if="session.loggedIn && store.migrationWarning"
        class="mt-6 flex items-start gap-2.5 rounded-xl border border-[color-mix(in_srgb,var(--ec-attention)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-attention)_10%,transparent)] px-4 py-3"
        role="status"
      >
        <span aria-hidden="true" class="mt-0.5 text-sm">⚠️</span>
        <p class="min-w-0 flex-1 text-xs leading-relaxed text-[var(--ec-fg-muted)]">
          {{ store.migrationWarning }}
        </p>
      </div>

      <div
        v-if="session.loggedIn && store.error && hasAny"
        class="mt-6 flex items-center gap-3 rounded-xl border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)] px-4 py-3"
        role="alert"
      >
        <p class="min-w-0 flex-1 text-sm text-[var(--ec-danger)]">{{ store.error }}</p>
        <UiButton size="small" :loading="store.loading" @click="retry">重试</UiButton>
      </div>

      <p
        v-if="!session.loggedIn"
        class="mt-6 rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-4 py-3 text-sm text-[var(--ec-fg-muted)]"
      >
        登录后即可查看和创建分组。
      </p>

      <!-- 加载 -->
      <div v-else-if="busy && !hasAny" class="mt-8 flex flex-col gap-2">
        <div
          v-for="index in 3"
          :key="index"
          class="h-14 animate-pulse rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)]"
        />
      </div>

      <!-- 失败 -->
      <div
        v-else-if="store.error && !hasAny"
        class="mt-8 flex flex-col items-start gap-3 rounded-xl border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)] px-5 py-4"
        role="alert"
      >
        <p class="text-sm text-[var(--ec-danger)]">{{ store.error }}</p>
        <UiButton size="small" :loading="store.loading" @click="retry">重试</UiButton>
      </div>

      <!-- 空状态 -->
      <div
        v-else-if="isEmpty"
        class="mt-8 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-[var(--ec-border)] px-6 py-14 text-center"
      >
        <span class="grid h-12 w-12 place-items-center rounded-2xl bg-[var(--ec-canvas-inset)]">
          <FolderIcon class="h-6 w-6 text-[var(--ec-fg-muted)]" />
        </span>
        <p class="text-sm text-[var(--ec-fg-muted)]">还没有分组，先建一个吧。</p>
        <UiButton type="primary" @click="openCreate">
          <PlusIcon class="h-4 w-4" />
          <span>新建分组</span>
        </UiButton>
      </div>

      <!-- 分组行列表（扁平，不是卡片） -->
      <ul v-else class="mt-8 flex flex-col gap-2">
        <li v-for="group in groups" :key="group.id">
          <div
            class="group flex items-center gap-3 rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-4 py-3 transition-colors hover:border-[color-mix(in_srgb,var(--ec-accent)_45%,var(--ec-border))] hover:bg-[var(--surface-hover)]"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ec-accent)]"
              :aria-label="`进入分组 ${group.name}`"
              @click="enter(group.id)"
            >
              <span
                class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[var(--ec-canvas-inset)]"
              >
                <FolderIcon class="h-4 w-4 text-[var(--ec-fg-muted)]" />
              </span>
              <span class="min-w-0 flex-1">
                <span
                  class="block truncate text-sm font-medium text-[var(--ec-fg)]"
                  :title="group.name"
                >
                  {{ group.name }}
                </span>
                <span class="mt-0.5 block truncate text-xs text-[var(--ec-fg-muted)]">
                  {{ group.count }} 个目录
                </span>
              </span>
              <ChevronRightIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
            </button>
            <button
              type="button"
              class="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] hover:text-[var(--ec-fg)]"
              :aria-label="`编辑 ${group.name}`"
              @click="openEdit(group.id)"
            >
              编辑
            </button>
          </div>
        </li>

        <!-- 未分组入口：只在存在未分组目录时出现 -->
        <li v-if="ungrouped.length">
          <button
            type="button"
            class="flex w-full items-center gap-3 rounded-xl border border-dashed border-[var(--ec-border)] px-4 py-3 text-left transition-colors hover:border-[color-mix(in_srgb,var(--ec-accent)_45%,var(--ec-border))] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ec-accent)]"
            aria-label="进入未分组目录"
            @click="enterUngrouped"
          >
            <span
              class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[var(--ec-canvas-inset)]"
            >
              <FolderIcon class="h-4 w-4 text-[var(--ec-fg-muted)]" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-[var(--ec-fg)]">未分组</span>
              <span class="mt-0.5 block truncate text-xs text-[var(--ec-fg-muted)]">
                {{ ungrouped.length }} 个目录
              </span>
            </span>
            <ChevronRightIcon class="h-4 w-4 shrink-0 text-[var(--ec-fg-muted)]" />
          </button>
        </li>
      </ul>

      <p
        v-if="store.error && hasAny"
        class="mt-4 flex items-center gap-3 text-xs text-[var(--ec-danger)]"
      >
        <span>{{ store.error }}</span>
        <button type="button" class="underline" @click="retry">重试</button>
      </p>
    </div>

    <WorkspaceEditorDialog v-model:show="editorOpen" :workspace="editing" @created="onCreated" />
  </main>
</template>
