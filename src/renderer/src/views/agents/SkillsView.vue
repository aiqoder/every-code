<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { LibrarySkillView } from 'chengzi-agent-sdk'
import ChevronDownIcon from '@/components/icons/ChevronDownIcon.vue'
import FolderIcon from '@/components/icons/FolderIcon.vue'
import SyncIcon from '@/components/icons/SyncIcon.vue'
import TrashTaperedIcon from '@/components/icons/TrashTaperedIcon.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import type { LocalLibrary, LocalSkillItem } from '@shared/local'
import { listServerSkills } from '@/api/library'
import { syncSkills, type SyncResult } from '@/api/sync'
import { sdkCall } from '@/lib/sdk'

/**
 * 技能页默认展示本机 &lt;数据根&gt;/skills 下的技能目录（根下有 SKILL.md）；
 * 安装包内 skills 收进默认折叠的「安装包能力」。
 * 服务端记录只用来标「已同步」和删除时级联清理，不作为列表来源。
 */

const message = useMessage()
const dialog = useDialog()

const serverSkills = ref<LibrarySkillView[]>([])
const serverLoaded = ref(false)
const library = ref<LocalLibrary | null>(null)
const loading = ref(true)
const syncing = ref(false)
const errorText = ref('')
const query = ref('')
const lastSync = ref<SyncResult | null>(null)
const busy = ref('')
const packagesOpen = ref(false)

const localSkills = computed(() => library.value?.skills || [])

const serverByName = computed(() => {
  const map = new Map<string, LibrarySkillView>()
  for (const item of serverSkills.value) map.set(item.name, item)
  return map
})

/** 本机有、服务端还没有记录。 */
const pendingSkills = computed(() => {
  if (!serverLoaded.value) return []
  return localSkills.value.filter(
    (item) => !item.packageId && !item.error && item.name && !serverByName.value.has(item.name)
  )
})

/** 搜索只过滤当前可见集合；安装包条目默认折叠，搜索时临时展开。 */
const matchedSkills = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) return localSkills.value
  return localSkills.value.filter((item) =>
    `${item.name} ${item.description} ${item.path}`.toLowerCase().includes(text)
  )
})

const rootSkills = computed(() => matchedSkills.value.filter((item) => !item.packageId))
const packageSkills = computed(() => matchedSkills.value.filter((item) => !!item.packageId))
const packagesExpanded = computed(() => packagesOpen.value || query.value.trim() !== '')

type SkillRow =
  | { type: 'item'; key: string; item: LocalSkillItem }
  | { type: 'package'; key: string; count: number }

const rows = computed<SkillRow[]>(() => {
  const out: SkillRow[] = rootSkills.value.map((item) => ({
    type: 'item',
    key: item.id,
    item
  }))
  if (packageSkills.value.length) {
    out.push({ type: 'package', key: 'package-header', count: packageSkills.value.length })
    if (packagesExpanded.value) {
      out.push(
        ...packageSkills.value.map((item) => ({
          type: 'item' as const,
          key: `package:${item.id}`,
          item
        }))
      )
    }
  }
  return out
})

function togglePackages(): void {
  if (query.value.trim()) return
  packagesOpen.value = !packagesOpen.value
}

function serverOf(item: LocalSkillItem): LibrarySkillView | undefined {
  return serverByName.value.get(item.name)
}

async function loadServerIndex(): Promise<void> {
  try {
    serverSkills.value = await listServerSkills()
    serverLoaded.value = true
  } catch {
    // 服务端不可用不影响本机列表展示，只是没有同步状态。
  }
}

async function load(): Promise<void> {
  loading.value = true
  errorText.value = ''
  try {
    library.value = await window.api.local.library()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取技能失败'
  } finally {
    loading.value = false
  }
  void loadServerIndex()
}

async function sync(): Promise<void> {
  if (syncing.value) return
  syncing.value = true
  lastSync.value = null
  try {
    lastSync.value = await syncSkills()
    await load()
    const result = lastSync.value
    if (!result.failed) {
      message.success(`同步完成：新增 ${result.created}，更新 ${result.updated}`)
    } else {
      message.warning(`同步完成但有 ${result.failed} 个失败`)
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '同步失败')
  } finally {
    syncing.value = false
  }
}

async function openDir(): Promise<void> {
  try {
    await window.api.local.openDir('skills')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '打开目录失败')
  }
}

async function findServerSkill(name: string): Promise<LibrarySkillView | undefined> {
  if (!serverLoaded.value) await loadServerIndex()
  return serverByName.value.get(name)
}

function remove(item: LocalSkillItem): void {
  if (busy.value) return
  dialog.warning({
    title: '删除技能',
    content: `删除「${item.name}」？会先删服务端记录（如有），再删本机目录 skills/${item.id}；服务端拒绝（例如仍有智能体在用）时本机目录保留。`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      busy.value = item.id
      try {
        const record = await findServerSkill(item.name)
        if (record) await sdkCall((client) => client.skills.remove(record.id), { method: 'write' })
        await window.api.local.remove('skills', item.id)
        await load()
        message.success('已删除技能')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除失败')
      } finally {
        busy.value = ''
      }
    }
  })
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      class="window-drag flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">技能</p>
        <p class="truncate text-[11px] text-[var(--ec-fg-muted)]">
          默认展示本机 skills/&lt;目录&gt;/SKILL.md · 安装包内技能默认折叠 · 包内只读
        </p>
      </div>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-2.5 text-xs text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-50"
        :disabled="syncing"
        @click="sync"
      >
        <SyncIcon class="h-3.5 w-3.5" :class="{ 'animate-spin': syncing }" />
        {{ syncing ? '同步中…' : '同步到服务端' }}
      </button>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        title="打开本机技能目录"
        @click="openDir"
      >
        <FolderIcon class="h-3.5 w-3.5" />
        打开目录
      </button>
      <input
        v-model="query"
        type="search"
        placeholder="搜索技能"
        aria-label="搜索技能"
        class="h-7 w-44 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <p
        v-if="errorText"
        class="mb-3 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--ec-danger)]"
      >
        {{ errorText }}
      </p>

      <p
        v-if="lastSync && (lastSync.errors.length || lastSync.created || lastSync.updated)"
        class="mb-3 rounded-md border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-3 py-2 text-xs leading-5 text-[var(--ec-fg-muted)]"
      >
        上次同步：新增 {{ lastSync.created }}，更新 {{ lastSync.updated }}，失败
        {{ lastSync.failed }}
        <span
          v-for="(item, index) in lastSync.errors"
          :key="index"
          class="block text-[var(--ec-attention)]"
        >
          {{ item }}
        </span>
      </p>

      <div
        v-if="pendingSkills.length"
        class="mb-3 rounded-md border border-[color-mix(in_srgb,var(--ec-attention)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-attention)_12%,transparent)] px-3 py-2 text-xs text-[var(--ec-attention)]"
      >
        本机还有 {{ pendingSkills.length }} 个技能未同步：{{
          pendingSkills.map((item) => item.name).join('、')
        }}
      </div>

      <div class="overflow-hidden rounded-xl border border-[var(--ec-border)]">
        <div v-if="rows.length" class="divide-y divide-[var(--ec-border)]">
          <template v-for="row in rows" :key="row.key">
            <button
              v-if="row.type === 'package'"
              type="button"
              class="flex w-full items-center gap-2 px-3.5 py-2.5 text-left hover:bg-[color-mix(in_srgb,var(--ec-fg)_4%,transparent)]"
              :aria-expanded="packagesExpanded ? 'true' : 'false'"
              @click="togglePackages"
            >
              <ChevronDownIcon
                class="h-3.5 w-3.5 shrink-0 text-[var(--ec-fg-muted)] transition-transform"
                :class="{ '-rotate-90': !packagesExpanded }"
              />
              <span class="text-xs font-medium">安装包能力</span>
              <span
                class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                >{{ row.count }}</span
              >
              <span class="text-[11px] text-[var(--ec-fg-muted)]">默认折叠 · 只读</span>
              <span class="ml-auto text-[11px] text-[var(--ec-fg-muted)]">
                {{ query.trim() ? '搜索中自动展开' : packagesExpanded ? '收起' : '展开' }}
              </span>
            </button>
            <div v-else class="flex items-start gap-3 px-3.5 py-2.5">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-baseline gap-1.5">
                  <span class="text-sm">{{ row.item.name || row.item.id }}</span>
                  <span
                    v-if="serverOf(row.item)?.isGlobal"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)] px-1.5 text-[11px] text-[var(--ec-accent)]"
                    >共享</span
                  >
                  <span
                    v-if="serverLoaded && serverOf(row.item)"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-success)]"
                    >已同步</span
                  >
                  <span
                    v-else-if="serverLoaded && !row.item.error"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-attention)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-attention)]"
                    >未同步</span
                  >
                  <span
                    v-if="row.item.error"
                    class="rounded-full bg-[color-mix(in_srgb,var(--ec-danger)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-danger)]"
                    >读取失败</span
                  >
                  <span
                    v-if="serverOf(row.item)?.usedBy"
                    class="text-[11px] text-[var(--ec-fg-muted)]"
                    >{{ serverOf(row.item)?.usedBy }} 个智能体在用</span
                  >
                </div>
                <p class="mt-0.5 line-clamp-1 text-xs text-[var(--ec-fg-muted)]">
                  {{ row.item.description || row.item.error || '暂无简介' }}
                </p>
                <p class="mt-0.5 truncate font-mono text-[11px] text-[var(--ec-fg-muted)]">
                  {{ row.item.path }}
                </p>
              </div>
              <span class="shrink-0 text-[11px] text-[var(--ec-fg-muted)]">
                {{ row.item.fileCount }} 个文件
              </span>
              <button
                type="button"
                class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_8%,transparent)] hover:text-[var(--ec-danger)] disabled:opacity-40"
                :disabled="busy !== '' || row.item.readonly"
                :title="row.item.readonly ? '来自安装包，请卸载或升级该安装包' : '删除技能'"
                :aria-label="row.item.readonly ? '来自安装包，不能单独删除' : '删除技能'"
                @click="remove(row.item)"
              >
                <TrashTaperedIcon class="h-3.5 w-3.5" />
              </button>
            </div>
          </template>
        </div>
        <p v-else class="px-3.5 py-3 text-xs text-[var(--ec-fg-muted)]">
          {{
            loading
              ? '读取中…'
              : query.trim()
                ? '没有匹配的技能'
                : '本机 skills 目录还没有技能，点「打开目录」添加'
          }}
        </p>
      </div>
    </div>
  </div>
</template>
