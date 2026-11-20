<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import UiButton from '@/components/ui/UiButton.vue'
import WorkspaceEditorDialog from '@/components/WorkspaceEditorDialog.vue'
import WorkspaceIcon from '@/components/WorkspaceIcon.vue'
import { type Workspace } from '@/api/workspaces'
import { useDialog, useMessage } from '@/components/ui/feedback'
import { useSessionStore } from '@/stores/sessionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useWorkspaceTabsStore } from '@/stores/workspaceTabsStore'
import FolderIcon from '@/views/chat/components/icons/FolderIcon.vue'
import PlusIcon from '@/views/chat/components/icons/PlusIcon.vue'

const router = useRouter()
const session = useSessionStore()
const store = useWorkspaceStore()
const tabs = useWorkspaceTabsStore()
const message = useMessage()
const dialog = useDialog()

const editorOpen = ref(false)
const editing = ref<Workspace | null>(null)
/** 已归档区默认收起，展开时才拉取已归档空间。 */
const archivedOpen = ref(false)
const archivedBusy = ref(false)
/** 首帧尚未发起加载时也按加载中展示，避免闪一下空状态。 */
const booted = ref(false)

const spaces = computed(() => store.items)
const busy = computed(() => !booted.value || store.loading)
const isEmpty = computed(
  () => booted.value && !store.loading && !store.error && spaces.value.length === 0
)

onMounted(async () => {
  // 布局层已完成首轮加载/迁移时直接用结果，避免重复请求把迁移错误冲掉。
  if (!store.items.length && !store.error) {
    await store.load().catch(() => undefined)
  }
  booted.value = true
})

// 登录、切换账号或更换服务器后重新拉取空间列表（apiKey/apiBase 变化都要跟上）。
watch(
  () => [session.loggedIn, session.apiBase, session.apiKey] as const,
  ([loggedIn]) => {
    // 旧账号编辑中的空间不能带到新账号上。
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

function openEdit(workspace: Workspace): void {
  editing.value = workspace
  editorOpen.value = true
}

function enter(workspace: Workspace): void {
  void router.push({ name: 'chat', query: { workspaceId: String(workspace.id) } })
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
  enter(workspace)
}

/** 展开/收起已归档区。展开时按需拉取，避免每次进首页都多一次请求。 */
async function toggleArchived(): Promise<void> {
  archivedOpen.value = !archivedOpen.value
  if (!archivedOpen.value) return
  archivedBusy.value = true
  try {
    await store.loadArchived()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '读取已归档空间失败')
  } finally {
    archivedBusy.value = false
  }
}

/**
 * 归档空间。工作空间没有删除：归档只把它从列表里隐去，
 * 对话、任务和本机目录绑定都原样保留，随时可以恢复。
 */
function onArchive(workspace: Workspace): void {
  dialog.warning({
    title: '归档工作空间',
    content: `归档后「${workspace.name}」会从空间列表里消失，但对话、任务和目录都不会被删除，可以随时恢复。`,
    positiveText: '归档',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await store.archive(workspace.id)
        tabs.close(workspace.id)
        message.success('已归档')
        if (archivedOpen.value) await store.loadArchived().catch(() => undefined)
      } catch (err) {
        message.error(err instanceof Error ? err.message : '归档失败')
      }
    }
  })
}

function onUnarchive(workspace: Workspace): void {
  dialog.warning({
    title: '恢复工作空间',
    content: `恢复后「${workspace.name}」会重新出现在空间列表里，原来的对话、任务和目录都还在。`,
    positiveText: '恢复',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await store.unarchive(workspace.id)
        message.success('已恢复')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '恢复失败')
      }
    }
  })
}
</script>

<template>
  <main class="flex h-full min-h-0 flex-col overflow-auto">
    <div class="mx-auto w-full max-w-5xl px-6 py-8 md:px-10">
      <header class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">工作空间</h1>
          <p class="mt-1.5 text-sm text-[var(--ec-fg-muted)]">
            每个空间有独立的对话和任务，空间下可以放多个本地目录。建议每个空间对应一项独立的工作。
          </p>
        </div>
        <UiButton type="primary" :disabled="!session.loggedIn" @click="openCreate">
          <PlusIcon class="h-4 w-4" />
          <span>新建空间</span>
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
        v-if="session.loggedIn && store.error && spaces.length"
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
        登录后即可查看和创建工作空间。
      </p>

      <!-- 加载 -->
      <div v-else-if="busy && !spaces.length" class="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <div
          v-for="index in 3"
          :key="index"
          class="h-[132px] animate-pulse rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)]"
        />
      </div>

      <!-- 失败 -->
      <div
        v-else-if="store.error && !spaces.length"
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
        <p class="text-sm text-[var(--ec-fg-muted)]">还没有工作空间，先建一个吧。</p>
        <UiButton type="primary" @click="openCreate">
          <PlusIcon class="h-4 w-4" />
          <span>新建空间</span>
        </UiButton>
      </div>

      <!-- 卡片 -->
      <ul v-else class="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <li
          v-for="workspace in spaces"
          :key="workspace.id"
          class="group relative flex rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] transition-colors focus-within:border-[color-mix(in_srgb,var(--ec-accent)_45%,var(--ec-border))] hover:border-[color-mix(in_srgb,var(--ec-accent)_45%,var(--ec-border))] hover:bg-[var(--surface-hover)]"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 cursor-pointer flex-col gap-3 rounded-xl p-4 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ec-accent)]"
            :aria-label="`进入工作空间 ${workspace.name}`"
            @click="enter(workspace)"
          >
            <div class="flex items-start gap-3">
              <span
                class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--ec-canvas-inset)]"
              >
                <WorkspaceIcon :icon="workspace.icon" class="h-5 w-5 text-[var(--ec-fg-muted)]" />
              </span>
              <div class="min-w-0 flex-1">
                <p
                  class="truncate pr-12 text-sm font-semibold text-[var(--ec-fg)]"
                  :title="workspace.name"
                >
                  {{ workspace.name }}
                </p>
                <p
                  class="mt-1 line-clamp-3 text-xs leading-relaxed text-[var(--ec-fg-muted)]"
                  :title="workspace.description"
                >
                  {{ workspace.description || '还没有描述' }}
                </p>
              </div>
            </div>
            <div class="mt-auto flex items-center gap-2 text-[11px] text-[var(--ec-fg-muted)]">
              <span class="rounded bg-[var(--ec-canvas-inset)] px-1.5 py-0.5">对话空间</span>
              <span class="truncate">点击进入对话</span>
            </div>
          </button>
          <div
            class="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
          >
            <button
              type="button"
              class="rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] hover:text-[var(--ec-fg)]"
              :aria-label="`编辑 ${workspace.name}`"
              @click="openEdit(workspace)"
            >
              编辑
            </button>
            <button
              type="button"
              class="rounded-md px-2 py-1 text-xs text-[var(--ec-fg-muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--ec-fg)_10%,transparent)] hover:text-[var(--ec-fg)]"
              :aria-label="`归档 ${workspace.name}`"
              @click="onArchive(workspace)"
            >
              归档
            </button>
          </div>
        </li>
      </ul>

      <!-- 已归档：工作空间没有删除，归档只是从列表隐去，这里可以随时恢复 -->
      <section v-if="session.loggedIn" class="mt-8">
        <button
          type="button"
          class="flex items-center gap-1.5 text-xs text-[var(--ec-fg-muted)] transition-colors hover:text-[var(--ec-fg)]"
          :aria-expanded="archivedOpen"
          @click="toggleArchived"
        >
          <span
            aria-hidden="true"
            class="inline-block transition-transform"
            :class="archivedOpen ? 'rotate-90' : ''"
          >
            ▸
          </span>
          <span>
            已归档空间{{ store.archivedItems.length ? `（${store.archivedItems.length}）` : '' }}
          </span>
        </button>

        <div
          v-if="archivedOpen"
          class="mt-3 overflow-hidden rounded-xl border border-[var(--ec-border)]"
        >
          <p v-if="archivedBusy" class="px-4 py-3 text-xs text-[var(--ec-fg-muted)]">加载中…</p>
          <p
            v-else-if="!store.archivedItems.length"
            class="px-4 py-3 text-xs text-[var(--ec-fg-muted)]"
          >
            还没有已归档的空间。
          </p>
          <ul v-else class="divide-y divide-[var(--ec-border)]">
            <li
              v-for="item in store.archivedItems"
              :key="item.id"
              class="flex items-center gap-3 px-4 py-3"
            >
              <span
                class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[var(--ec-canvas-inset)]"
              >
                <WorkspaceIcon :icon="item.icon" class="h-4 w-4 text-[var(--ec-fg-muted)]" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm text-[var(--ec-fg)]">{{ item.name }}</p>
                <p class="mt-0.5 text-xs text-[var(--ec-fg-muted)]">
                  归档于 {{ item.archivedAt || '未知时间' }}
                </p>
              </div>
              <button
                type="button"
                class="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--ec-accent)] transition-colors hover:bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)]"
                :aria-label="`恢复 ${item.name}`"
                @click="onUnarchive(item)"
              >
                恢复
              </button>
            </li>
          </ul>
        </div>
      </section>

      <p
        v-if="store.error && spaces.length"
        class="mt-4 flex items-center gap-3 text-xs text-[var(--ec-danger)]"
      >
        <span>{{ store.error }}</span>
        <button type="button" class="underline" @click="retry">重试</button>
      </p>
    </div>

    <WorkspaceEditorDialog v-model:show="editorOpen" :workspace="editing" @created="onCreated" />
  </main>
</template>
