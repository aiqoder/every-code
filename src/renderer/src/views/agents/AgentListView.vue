<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import ShopIcon from '@/components/icons/ShopIcon.vue'
import RefreshIcon from '@/components/icons/RefreshIcon.vue'
import TrashTaperedIcon from '@/components/icons/TrashTaperedIcon.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import AgentSettingsDialog from './components/AgentSettingsDialog.vue'
import InstallPackagePanel from './components/InstallPackagePanel.vue'
import StoreDialog from './StoreDialog.vue'
import { createAgent, makeAgentId } from '@/api/agents'
import {
  installAgentPackageFile,
  removeAgentAndPackage,
  type PackageInstallOutcome
} from '@/api/packages'
import { listRunnableAgents, type AgentItem } from '@/api/catalog'
import { ensureClientId } from '@/lib/clientId'
import { resolveAvatarUrl } from '@/lib/avatar'

/**
 * 智能体列表：只列本机能用的那些。
 *
 * 服务端按账号返回全部设备的智能体（共享桶 + 各 clientId），直接平铺会把别台电脑
 * 装出来的条目也列进来——它们的技能目录在本机不存在，选中只会报错。
 * 所以这里按「技能目录在本机是否存在」过滤（listRunnableAgents）。
 * clientId 为空只表示它在控制台创建、对本账号各客户端共享，不影响归属。
 */

const message = useMessage()
const dialog = useDialog()

const myClientId = ensureClientId()
const agents = ref<AgentItem[]>([])
const query = ref('')
const loading = ref(true)
const errorText = ref('')
const busy = ref(false)

function isMine(agent: AgentItem): boolean {
  return agent.clientId === myClientId && myClientId !== ''
}

/** 本账号下的智能体都可改；只有服务端没下发的全局智能体不可编辑。 */
function canEdit(agent: AgentItem): boolean {
  return !agent.isGlobal
}

const shown = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) return agents.value
  return agents.value.filter((agent) =>
    `${agent.name} ${agent.agentId} ${agent.description}`.toLowerCase().includes(text)
  )
})

async function load(): Promise<void> {
  loading.value = true
  errorText.value = ''
  try {
    agents.value = await listRunnableAgents()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取服务端智能体失败'
  } finally {
    loading.value = false
  }
}

/** 配置直接在弹窗里改，不再跳到单独页面。 */
const settingsOpen = ref(false)
const settingsAgent = ref<{ id: number; agentId: string; name: string } | null>(null)

function openConfig(agent: AgentItem): void {
  settingsAgent.value = { id: agent.id, agentId: agent.agentId, name: agent.name }
  settingsOpen.value = true
}

const formOpen = ref(false)
const form = reactive({ name: '', description: '', systemPrompt: '', avatar: '' })

function openCreate(): void {
  form.name = ''
  form.description = ''
  form.systemPrompt = ''
  form.avatar = ''
  formOpen.value = true
}

async function saveForm(): Promise<void> {
  const name = form.name.trim()
  if (!name) {
    message.warning('请填写智能体名称')
    return
  }
  if (busy.value) return
  busy.value = true
  try {
    await createAgent({
      agentId: makeAgentId(name),
      clientId: myClientId,
      name,
      description: form.description.trim(),
      systemPrompt: form.systemPrompt,
      avatar: form.avatar.trim() || undefined
    })
    formOpen.value = false
    await load()
    message.success('已新建智能体')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    busy.value = false
  }
}

const installing = ref(false)
const storeOpen = ref(false)
const installOpen = ref(false)
const installError = ref('')
const dropActive = ref(false)

function openInstall(): void {
  installError.value = ''
  installOpen.value = true
}

/** 拖入/选择的 .cpk：解包落盘 → 同步工具/技能 → 建智能体并绑定。 */
async function installFiles(files: File[]): Promise<void> {
  const accepted = files.filter((file) => /\.(cpk|agent)$/i.test(file.name))
  if (!accepted.length) {
    if (installOpen.value) installError.value = '请选择 .cpk 或 .agent 文件'
    else message.warning('只支持拖入 .cpk 或 .agent 安装包')
    return
  }
  if (!window.api?.files?.pathForFile || !window.api.local.installPackageFile) {
    message.error('只能在桌面端安装')
    return
  }
  installing.value = true
  installError.value = ''
  try {
    let last: PackageInstallOutcome | null = null
    for (const file of accepted) {
      const filePath = window.api.files.pathForFile(file)
      if (!filePath) throw new Error('没有读到文件路径')
      last = await installAgentPackageFile(filePath)
    }
    installOpen.value = false
    await load()
    if (last) {
      for (const warning of last.warnings.slice(0, 3)) message.warning(warning)
      message.success(`${last.created ? '已安装' : '已更新'}「${last.agent.name}」`)
    }
  } catch (err) {
    const text = err instanceof Error ? err.message : '安装失败'
    if (installOpen.value) installError.value = text
    else message.error(text)
  } finally {
    installing.value = false
  }
}

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types || []).includes('Files')
}

function onPageDragEnter(event: DragEvent): void {
  if (hasFiles(event)) dropActive.value = true
}

function onPageDragLeave(event: DragEvent): void {
  if (!event.relatedTarget) dropActive.value = false
}

function onPageDrop(event: DragEvent): void {
  dropActive.value = false
  const files = event.dataTransfer?.files
  if (!files?.length) return
  void installFiles([...files])
}

function confirmRemove(agent: AgentItem): void {
  if (busy.value) return
  dialog.warning({
    title: '删除智能体',
    content: `删除「${agent.name}」？服务端记录会一并删除，不可恢复。`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      busy.value = true
      try {
        // 安装包带来的智能体，本机技能/工具/配置也一起清掉，避免留下死条目。
        await removeAgentAndPackage(agent.id, agent.agentId)
        await load()
        message.success('已删除智能体')
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除失败')
      } finally {
        busy.value = false
      }
    }
  })
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div
    class="relative flex min-h-0 flex-1 flex-col"
    @dragenter="onPageDragEnter"
    @dragover.prevent
    @dragleave="onPageDragLeave"
    @drop.prevent="onPageDrop"
  >
    <div
      class="window-drag flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">全部智能体</p>
      </div>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
        title="从服务端商店安装或更新智能体"
        @click="storeOpen = true"
      >
        <ShopIcon class="h-3.5 w-3.5" />
        应用商店
      </button>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-50"
        :disabled="installing"
        title="从 .cpk / .agent 安装智能体（含技能和工具）"
        @click="openInstall"
      >
        <PlusIcon class="h-3.5 w-3.5" />
        {{ installing ? '安装中…' : '安装包' }}
      </button>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-2.5 text-xs text-[var(--ec-accent)] hover:brightness-110"
        @click="openCreate"
      >
        <PlusIcon class="h-3.5 w-3.5" />
        新建
      </button>
      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-50"
        :disabled="loading || busy"
        @click="load"
      >
        <RefreshIcon class="h-3.5 w-3.5" :class="{ 'animate-spin': loading }" />
        从服务端刷新
      </button>
      <input
        v-model="query"
        type="search"
        placeholder="搜索智能体"
        aria-label="搜索智能体"
        class="h-7 w-48 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      <p
        v-if="errorText"
        class="mb-3 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--ec-danger)_12%,transparent)] px-3 py-2 text-sm text-[var(--ec-danger)]"
      >
        {{ errorText }}
      </p>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <article
          v-for="agent in shown"
          :key="agent.id"
          class="group flex flex-col rounded-xl border border-[var(--ec-border)] px-3.5 py-3 ec-skin-raised"
        >
          <div class="flex items-start gap-2.5">
            <UiAvatar :name="agent.name" :image="resolveAvatarUrl(agent.avatar)" :size="36" />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-baseline gap-1.5">
                <span class="truncate text-sm font-medium">{{ agent.name }}</span>
                <span
                  v-if="agent.isDefault"
                  class="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] px-1.5 text-[11px] text-[var(--ec-accent)]"
                  title="服务端默认智能体：不选时由它执行"
                >
                  默认
                </span>
              </div>
              <div class="mt-1 flex flex-wrap items-center gap-1.5">
                <span
                  class="rounded-full px-1.5 text-[11px]"
                  :class="
                    isMine(agent)
                      ? 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
                      : 'bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)] text-[var(--ec-accent)]'
                  "
                >
                  {{ isMine(agent) ? '本机' : '共享' }}
                </span>
                <span class="truncate font-mono text-[11px] text-[var(--ec-fg-muted)]">{{
                  agent.agentId
                }}</span>
              </div>
              <p class="mt-1.5 line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]">
                {{ agent.description || '暂无简介' }}
              </p>
            </div>
          </div>

          <div class="mt-auto flex items-center gap-2 border-t border-[var(--ec-border)] pt-2.5">
            <span class="min-w-0 flex-1 truncate text-[11px] text-[var(--ec-fg-muted)]">
              {{ agent.skills.length }} 个技能
            </span>
            <template v-if="canEdit(agent)">
              <button
                type="button"
                class="h-7 shrink-0 rounded-md px-2 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
                @click="openConfig(agent)"
              >
                配置
              </button>
              <button
                type="button"
                class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_8%,transparent)] hover:text-[var(--ec-danger)] disabled:opacity-40"
                :disabled="busy"
                title="删除智能体"
                aria-label="删除智能体"
                @click="confirmRemove(agent)"
              >
                <TrashTaperedIcon class="h-3.5 w-3.5" />
              </button>
            </template>
            <span v-else class="text-[11px] text-[var(--ec-fg-muted)]">全局</span>
          </div>
        </article>
      </div>

      <p v-if="!loading && !shown.length" class="py-3 text-xs text-[var(--ec-fg-muted)]">
        {{ query.trim() ? '没有匹配的智能体' : '还没有智能体，点右上「新建」' }}
      </p>
    </div>

    <UiDialog v-model:show="formOpen" title="新建智能体" width="560px">
      <div class="space-y-3">
        <label class="block">
          <span class="mb-1 block text-xs text-[var(--ec-fg-muted)]">名称</span>
          <UiField v-model="form.name" autofocus placeholder="例如：代码助手" :maxlength="80" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-[var(--ec-fg-muted)]">简介</span>
          <UiField v-model="form.description" placeholder="一句话说明它擅长什么" :maxlength="200" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-[var(--ec-fg-muted)]">头像</span>
          <UiField v-model="form.avatar" placeholder="图片 URL 或 data URI，可留空" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-[var(--ec-fg-muted)]">系统提示词</span>
          <UiTextarea
            v-model="form.systemPrompt"
            :rows="8"
            placeholder="描述角色、边界和输出习惯；留空则用服务端默认"
          />
        </label>
      </div>
      <template #footer>
        <button
          type="button"
          class="h-8 rounded-md border border-[var(--ec-field-border)] px-3 text-sm hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="formOpen = false"
        >
          取消
        </button>
        <button
          type="button"
          class="h-8 rounded-md bg-[var(--ec-accent)] px-3 text-sm text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
          :disabled="busy"
          @click="saveForm"
        >
          保存
        </button>
      </template>
    </UiDialog>

    <AgentSettingsDialog v-model:show="settingsOpen" :agent="settingsAgent" @saved="load" />

    <StoreDialog v-model:show="storeOpen" @installed="load" />

    <InstallPackagePanel
      :show="installOpen"
      :busy="installing"
      :error="installError"
      @close="installOpen = false"
      @files="installFiles"
    />

    <div
      v-if="dropActive || installing"
      class="pointer-events-none fixed inset-3 z-20 flex items-center justify-center window-no-drag rounded-xl border-2 border-dashed border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-canvas)_88%,transparent)]"
    >
      <p class="text-sm font-medium text-[var(--ec-accent)]">
        {{ installing ? '正在安装智能体包…' : '松开安装智能体包' }}
      </p>
    </div>
  </div>
</template>
