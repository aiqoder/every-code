<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import type {
  AgentView,
  LibrarySkillView,
  LibraryToolView,
  McpServerView,
  ParamInput,
  SaveAgentInput
} from 'chengzi-agent-sdk'
import type { InstalledAgentPackage } from '@shared/local'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import { isImageAvatar, resolveAvatarUrl } from '@/lib/avatar'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import { getAgent, updateAgent, uploadAgentAvatar } from '@/api/agents'
import { removeAgentAndPackage } from '@/api/packages'
import PackageConfigDialog from './components/PackageConfigDialog.vue'
import { listServerMcpServers, listServerSkills, listServerTools } from '@/api/library'

/**
 * 智能体配置页：/agents/:id/config，布局与交互对齐服务端控制台
 * （web/src/views/console/agents/edit.vue）：
 * 顶部状态栏 + 左侧「人设」大卡 + 右侧工具/技能栏，工具与技能在弹窗里勾选后立即保存。
 */

const route = useRoute()
/** macOS 没有顶栏后，红绿灯直接压在页面顶部，独立页头要自己让出来。 */
const mac = window.electron?.process.platform === 'darwin'
const props = withDefaults(
  defineProps<{
    /** 在弹窗里复用时由外面传 id：此时路由上没有 :id。 */
    agentId?: number
    /** 嵌入模式：不显示返回、包配置、删除，只保留编辑主体与保存。 */
    embedded?: boolean
  }>(),
  { embedded: false }
)

const emit = defineEmits<{ saved: [] }>()

const router = useRouter()
const message = useMessage()
const dialog = useDialog()

const AVATAR_PRESETS = ['🤖', '🍊', '🦊', '🧠', '🛠️', '📊', '📝', '✨', '⚙️', '🧭']
const AGENT_ID_RE = /^[A-Za-z]+(-[A-Za-z]+)*$/

const agentId = computed(() => props.agentId ?? Number(route.params.id))
const agent = ref<AgentView | null>(null)
/** 本账号下的智能体都可改；只有服务端没下发的全局智能体不可编辑。 */
const canEdit = computed(() => !!agent.value && !agent.value.isGlobal)

const loading = ref(true)
const failed = ref(false)
const saving = ref(false)
const leavingQuietly = ref(false)

const form = reactive({
  agentKey: '',
  name: '',
  description: '',
  avatar: '🤖',
  version: '1.0.0',
  systemPrompt: ''
})

// 绑定的库条目 ID 与库全量列表（用于展示名称）。
const toolIds = ref<number[]>([])
const skillIds = ref<number[]>([])
/** 绑定的 MCP 连接器：挂载整台连接器的工具目录，目录增删自动跟随。 */
const mcpServerIds = ref<number[]>([])
const libraryTools = ref<LibraryToolView[]>([])
const librarySkills = ref<LibrarySkillView[]>([])
const libraryMcpServers = ref<McpServerView[]>([])
/** 这个智能体如果是 .cpk 装出来的，包自带的配置界面用弹窗打开。 */
const installedPackage = ref<InstalledAgentPackage | null>(null)
const packageDialog = ref(false)
const libraryLoading = ref(false)
// 管理员共享条目默认挂载；按「库里是共享条目、但没勾选」算出这个智能体取消掉的。
const disabledToolIds = computed(() =>
  libraryTools.value
    .filter((item) => item.isGlobal && !toolIds.value.includes(item.id))
    .map((item) => item.id)
)
const disabledSkillIds = computed(() =>
  librarySkills.value
    .filter((item) => item.isGlobal && !skillIds.value.includes(item.id))
    .map((item) => item.id)
)

const baseline = ref('')

/** MCP 目录行（mcp__<slug>__<tool>）只走连接器绑定，不进工具列表。 */
function isMcpTool(tool: { name: string }): boolean {
  return tool.name.toLowerCase().startsWith('mcp__')
}

const plainTools = computed(() => libraryTools.value.filter((tool) => !isMcpTool(tool)))

const boundTools = computed(
  () =>
    toolIds.value
      .map((id) => plainTools.value.find((item) => item.id === id))
      .filter(Boolean) as LibraryToolView[]
)
const boundMcpServers = computed(
  () =>
    mcpServerIds.value
      .map((id) => libraryMcpServers.value.find((item) => item.id === id))
      .filter(Boolean) as McpServerView[]
)
const boundSkills = computed(
  () =>
    skillIds.value
      .map((id) => librarySkills.value.find((item) => item.id === id))
      .filter(Boolean) as LibrarySkillView[]
)

// 右栏三个区块默认折叠，展开看全部。
const openSections = reactive({ tools: false, connectors: false, skills: false })
function toggleSection(key: 'tools' | 'connectors' | 'skills'): void {
  openSections[key] = !openSections[key]
}

// 绑定选择器状态。
const toolPicker = ref(false)
const skillPicker = ref(false)
const mcpPicker = ref(false)
const bindingSaving = ref(false)

// 未保存修改时离开页面：本地弹窗，拿到「离开 / 继续编辑」的结果。
const leaveOpen = ref(false)
let leaveResolve: ((ok: boolean) => void) | null = null

function agentKeyError(raw: string): string {
  const id = raw.trim()
  if (!id) return '请填写智能体 ID'
  if (id.length > 64 || !AGENT_ID_RE.test(id)) {
    return '智能体 ID 只能由字母组成，多段之间用中划线连接'
  }
  return ''
}

function personaSnapshot(): string {
  return JSON.stringify({
    agentKey: form.agentKey,
    name: form.name,
    description: form.description,
    avatar: form.avatar,
    version: form.version,
    systemPrompt: form.systemPrompt,
    toolIds: [...toolIds.value].sort(),
    skillIds: [...skillIds.value].sort(),
    mcpServerIds: [...mcpServerIds.value].sort()
  })
}

const dirty = computed(() => baseline.value !== '' && personaSnapshot() !== baseline.value)

const avatarInput = ref<HTMLInputElement | null>(null)
const uploadingAvatar = ref(false)

/** 选一张本地图片上传：图存服务端，换台电脑打开同一个智能体也能看到。 */
async function onAvatarPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  uploadingAvatar.value = true
  try {
    const saved = await uploadAgentAvatar(agentId.value, file)
    agent.value = saved
    form.avatar = saved.avatar || ''
    message.success('头像已保存到服务端')
    emit('saved')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '上传头像失败')
  } finally {
    uploadingAvatar.value = false
  }
}

const PROTOCOL_LABELS: Record<string, string> = {
  server: '服务端',
  websocket: '客户端',
  http: 'HTTP'
}

function protocolLabel(protocol: string): string {
  return PROTOCOL_LABELS[protocol] || protocol
}

function protocolTagClass(protocol: string): string {
  if (protocol === 'server') {
    return 'bg-[color-mix(in_srgb,var(--ec-attention)_16%,transparent)] text-[var(--ec-attention)]'
  }
  if (protocol === 'http') {
    return 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-accent)]'
  }
  return 'bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] text-[var(--ec-success)]'
}

function skillWhere(skill: LibrarySkillView): string {
  if (skill.protocol === 'http') return skill.http?.url || '未填 URL'
  if (skill.protocol === 'server') return '服务端正文'
  return skill.folder || '未填目录'
}

function toolWhere(tool: LibraryToolView): string {
  if (tool.protocol === 'local') return '服务端本地'
  if (tool.protocol === 'websocket') return 'WebSocket 调用'
  return tool.http?.url || '未填 URL'
}

function countParams(params: ParamInput[] | undefined): number {
  let total = 0
  const walk = (list: ParamInput[] | undefined): void => {
    for (const param of list ?? []) {
      total += 1
      if (param.children?.length) walk(param.children)
    }
  }
  walk(params)
  return total
}

/** 服务端 AgentView → 保存体：工具/技能只传绑定的库条目 ID。 */
function bodyOf(item: AgentView): SaveAgentInput {
  return {
    agentId: item.agentId,
    clientId: item.clientId || undefined,
    name: item.name,
    description: item.description,
    systemPrompt: item.systemPrompt,
    avatar: item.avatar || '',
    version: item.version,
    isDefault: item.isDefault === true,
    toolIds: (item.tools ?? []).flatMap((tool) =>
      tool.id > 0 && !isMcpTool(tool) ? [tool.id] : []
    ),
    skillIds: (item.skills ?? []).flatMap((skill) => (skill.id > 0 ? [skill.id] : []))
  }
}

async function loadLibrary(): Promise<void> {
  libraryLoading.value = true
  try {
    const [tools, skills, servers] = await Promise.all([
      listServerTools(),
      listServerSkills(),
      listServerMcpServers()
    ])
    libraryTools.value = tools
    librarySkills.value = skills
    libraryMcpServers.value = servers
  } catch (err) {
    message.error(err instanceof Error ? err.message : '读取能力库失败')
  } finally {
    libraryLoading.value = false
  }
}

async function loadDetail(): Promise<void> {
  loading.value = true
  failed.value = false
  try {
    const id = agentId.value
    if (!Number.isFinite(id) || id <= 0) throw new Error('智能体标识无效')
    const full = await getAgent(id)
    agent.value = full
    form.agentKey = full.agentId || ''
    form.name = full.name || ''
    form.description = full.description || ''
    form.avatar = full.avatar || '🤖'
    form.version = full.version || ''
    form.systemPrompt = full.systemPrompt || ''
    toolIds.value = (full.tools ?? []).flatMap((tool) => (tool.id > 0 ? [tool.id] : []))
    skillIds.value = (full.skills ?? []).flatMap((skill) => (skill.id > 0 ? [skill.id] : []))
    // SDK 类型还没声明 mcpServerIds；服务端已经返回。
    const detail = full as AgentView & { mcpServerIds?: number[] }
    mcpServerIds.value = (detail.mcpServerIds ?? []).filter((id) => id > 0)
    baseline.value = personaSnapshot()
    try {
      installedPackage.value = (await window.api?.local?.packageGet(full.agentId || '')) || null
    } catch {
      installedPackage.value = null
    }
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  if (saving.value || !agent.value) return
  if (!canEdit.value) {
    message.warning('全局智能体只读，不能修改')
    return
  }
  const idError = agentKeyError(form.agentKey)
  if (idError) {
    message.warning(idError)
    return
  }
  if (!form.name.trim()) {
    message.warning('请填写智能体名称')
    return
  }
  saving.value = true
  try {
    const saved = await updateAgent(agentId.value, {
      agentId: form.agentKey.trim(),
      clientId: agent.value.clientId || undefined,
      name: form.name.trim(),
      description: form.description.trim(),
      systemPrompt: form.systemPrompt,
      avatar: form.avatar.trim(),
      version: form.version.trim(),
      isDefault: agent.value.isDefault === true,
      toolIds: [...toolIds.value],
      skillIds: [...skillIds.value],
      disabledToolIds: disabledToolIds.value,
      disabledSkillIds: disabledSkillIds.value,
      mcpServerIds: [...mcpServerIds.value]
    })
    agent.value = saved
    baseline.value = personaSnapshot()
    message.success('已保存')
    emit('saved')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    saving.value = false
  }
}

function removeCurrent(): void {
  if (!canEdit.value || saving.value) return
  dialog.warning({
    title: '删除确认',
    content: `确定删除智能体「${form.name || '未命名'}」？`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async (): Promise<void> => {
      // 安装包带来的智能体，本机技能/工具/配置跟着一起清掉。
      await removeAgentAndPackage(agentId.value, form.agentKey)
      leavingQuietly.value = true
      message.success('已删除')
      await router.push('/agents')
    }
  })
}

function openToolPicker(): void {
  toolPicker.value = true
}

function openSkillPicker(): void {
  skillPicker.value = true
}

function openMcpPicker(): void {
  mcpPicker.value = true
}

function toggleMcpServer(id: number, on: boolean): void {
  mcpServerIds.value = on
    ? [...mcpServerIds.value, id]
    : mcpServerIds.value.filter((item) => item !== id)
}

function onMcpCheck(id: number, event: Event): void {
  toggleMcpServer(id, (event.target as HTMLInputElement).checked)
}

function toggleTool(id: number, on: boolean): void {
  toolIds.value = on ? [...toolIds.value, id] : toolIds.value.filter((item) => item !== id)
}

function toggleSkill(id: number, on: boolean): void {
  skillIds.value = on ? [...skillIds.value, id] : skillIds.value.filter((item) => item !== id)
}

function onToolCheck(id: number, event: Event): void {
  toggleTool(id, (event.target as HTMLInputElement).checked)
}

function onSkillCheck(id: number, event: Event): void {
  toggleSkill(id, (event.target as HTMLInputElement).checked)
}

/** 选择器确认：立即保存绑定，不依赖主表单的保存按钮。 */
/** 连接器选择器确认：立即保存绑定。 */
async function confirmMcpBinding(): Promise<void> {
  if (!canEdit.value) {
    message.warning('全局智能体只读，不能修改绑定')
    return
  }
  if (bindingSaving.value) return
  bindingSaving.value = true
  try {
    const current = await getAgent(agentId.value)
    await updateAgent(agentId.value, {
      ...bodyOf(current),
      toolIds: [...toolIds.value],
      skillIds: [...skillIds.value],
      disabledToolIds: disabledToolIds.value,
      disabledSkillIds: disabledSkillIds.value,
      mcpServerIds: [...mcpServerIds.value]
    })
    mcpPicker.value = false
    message.success('连接器绑定已保存')
    baseline.value = personaSnapshot()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存绑定失败')
  } finally {
    bindingSaving.value = false
  }
}

async function confirmToolBinding(): Promise<void> {
  if (!canEdit.value) {
    message.warning('全局智能体只读，不能修改绑定')
    return
  }
  if (bindingSaving.value) return
  bindingSaving.value = true
  try {
    const current = await getAgent(agentId.value)
    await updateAgent(agentId.value, {
      ...bodyOf(current),
      toolIds: [...toolIds.value],
      disabledToolIds: disabledToolIds.value,
      disabledSkillIds: disabledSkillIds.value,
      mcpServerIds: [...mcpServerIds.value]
    })
    toolPicker.value = false
    message.success('工具绑定已保存')
    baseline.value = personaSnapshot()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存绑定失败')
  } finally {
    bindingSaving.value = false
  }
}

async function confirmSkillBinding(): Promise<void> {
  if (!canEdit.value) {
    message.warning('全局智能体只读，不能修改绑定')
    return
  }
  if (bindingSaving.value) return
  bindingSaving.value = true
  try {
    const current = await getAgent(agentId.value)
    await updateAgent(agentId.value, {
      ...bodyOf(current),
      skillIds: [...skillIds.value],
      disabledToolIds: disabledToolIds.value,
      disabledSkillIds: disabledSkillIds.value,
      mcpServerIds: [...mcpServerIds.value]
    })
    skillPicker.value = false
    message.success('技能绑定已保存')
    baseline.value = personaSnapshot()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存绑定失败')
  } finally {
    bindingSaving.value = false
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (toolPicker.value || skillPicker.value || mcpPicker.value || leaveOpen.value) return
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    void save()
  }
}

function askLeave(): Promise<boolean> {
  leaveOpen.value = true
  return new Promise<boolean>((resolve) => {
    leaveResolve = resolve
  })
}

function answerLeave(ok: boolean): void {
  leaveOpen.value = false
  const resolve = leaveResolve
  leaveResolve = null
  resolve?.(ok)
}

onBeforeRouteLeave(async () => {
  if (leavingQuietly.value || !dirty.value) return true
  return askLeave()
})

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void loadLibrary()
  void loadDetail()
})

onUnmounted(() => window.removeEventListener('keydown', onKeydown))

onBeforeUnmount(() => {
  answerLeave(false)
})

watch(
  () => route.params.id,
  (next, prev) => {
    if (next && next !== prev) {
      answerLeave(false)
      void loadDetail()
    }
  }
)
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-[var(--ec-canvas-subtle)] text-[var(--ec-fg)]">
    <header
      class="window-drag flex shrink-0 items-center gap-3 border-b border-[var(--ec-border)] py-2.5"
      :class="mac && !props.embedded ? 'pl-[84px] pr-4' : 'px-4'"
    >
      <button
        v-if="!props.embedded"
        type="button"
        class="h-7 shrink-0 rounded-md px-1.5 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
        @click="router.push('/agents')"
      >
        ← 返回
      </button>
      <UiAvatar :name="form.name || '智能体'" :image="resolveAvatarUrl(form.avatar)" :size="32" />
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-sm font-semibold tracking-tight">
          {{ form.name || '未命名' }}
        </h1>
        <p class="mt-0.5 flex flex-wrap items-center gap-2.5 text-[11px] text-[var(--ec-fg-muted)]">
          <span v-if="form.agentKey.trim()" class="font-mono">{{ form.agentKey.trim() }}</span>
          <span>工具 {{ toolIds.length }}</span>
          <span>技能 {{ skillIds.length }}</span>
          <span v-if="agent?.isDefault" class="text-[var(--ec-accent)]">默认</span>
          <span v-if="agent && !agent.clientId" class="text-[var(--ec-accent)]">共享</span>
          <span v-if="dirty" class="text-[var(--ec-accent)]">未保存</span>
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <button
          v-if="!props.embedded && installedPackage?.hasUi"
          type="button"
          class="h-7 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="packageDialog = true"
        >
          包配置
        </button>
        <button
          v-if="canEdit && !props.embedded"
          type="button"
          class="h-7 rounded-md border border-[color-mix(in_srgb,var(--ec-danger)_35%,transparent)] px-2.5 text-xs text-[var(--ec-danger)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)] disabled:opacity-40"
          :disabled="saving"
          @click="removeCurrent"
        >
          删除
        </button>
        <button
          type="button"
          class="h-7 rounded-md bg-[var(--ec-accent)] px-3 text-xs text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
          :disabled="saving || loading || failed || !canEdit"
          :title="canEdit ? undefined : '全局智能体只读'"
          @click="save"
        >
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </header>

    <div class="min-h-0 flex-1 overflow-auto px-4 py-3">
      <p
        v-if="failed"
        class="rounded-xl border border-[var(--ec-border)] ec-skin-raised px-4 py-6 text-center text-sm"
      >
        没有读到这个智能体
        <button
          type="button"
          class="mt-3 block mx-auto h-7 rounded-md border border-[var(--ec-field-border)] px-3 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="loadDetail"
        >
          重试
        </button>
      </p>

      <p v-else-if="loading" class="py-3 text-xs text-[var(--ec-fg-muted)]">正在读取配置…</p>

      <div v-else class="studio-grid">
        <section class="rounded-xl border border-[var(--ec-border)] ec-skin-raised p-4">
          <UiField
            v-model="form.agentKey"
            class="font-mono"
            :maxlength="64"
            placeholder="ID，例如 order-helper"
            :disabled="!canEdit"
          />
          <p class="mt-1 text-[11px] text-[var(--ec-fg-muted)]">
            只含字母，多段用中划线连接。同一账号内不能重复。
          </p>

          <div class="identity mt-3">
            <UiField v-model="form.name" placeholder="名称" :maxlength="80" :disabled="!canEdit" />
            <UiField
              v-model="form.version"
              class="font-mono"
              placeholder="版本"
              :maxlength="20"
              :disabled="!canEdit"
            />
          </div>

          <UiField
            v-model="form.description"
            class="mt-3"
            placeholder="一句话说明它擅长什么"
            :maxlength="200"
            :disabled="!canEdit"
          />

          <div class="mt-3 flex flex-wrap items-center gap-1.5">
            <button
              v-for="emoji in AVATAR_PRESETS"
              :key="emoji"
              type="button"
              class="grid h-[34px] w-[34px] place-items-center rounded-lg border text-base leading-none disabled:opacity-50"
              :class="
                form.avatar === emoji
                  ? 'border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-accent)_12%,transparent)]'
                  : 'border-[var(--ec-border)] bg-[var(--ec-canvas)]'
              "
              :disabled="!canEdit"
              @click="form.avatar = emoji"
            >
              {{ emoji }}
            </button>
            <!-- 上传的图存在服务端，avatar 里是接口地址；这时不再显示只能填 emoji 的输入框。 -->
            <template v-if="isImageAvatar(form.avatar)">
              <span
                class="flex h-[34px] items-center gap-1.5 rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas)] px-2.5 text-xs text-[var(--ec-fg-muted)]"
              >
                已使用上传的图片
              </span>
              <button
                type="button"
                class="h-[34px] rounded-lg border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-40"
                :disabled="!canEdit || uploadingAvatar"
                @click="avatarInput?.click()"
              >
                {{ uploadingAvatar ? '上传中…' : '更换图片' }}
              </button>
              <button
                type="button"
                class="h-[34px] rounded-lg px-2.5 text-xs text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)] disabled:opacity-40"
                :disabled="!canEdit || uploadingAvatar"
                @click="form.avatar = '🤖'"
              >
                改用表情
              </button>
            </template>
            <template v-else>
              <UiField
                v-model="form.avatar"
                class="w-[72px]"
                :maxlength="8"
                placeholder="头像"
                :disabled="!canEdit"
              />
              <button
                type="button"
                class="h-[34px] rounded-lg border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-40"
                :disabled="!canEdit || uploadingAvatar"
                @click="avatarInput?.click()"
              >
                {{ uploadingAvatar ? '上传中…' : '上传图片' }}
              </button>
            </template>
            <input
              ref="avatarInput"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              class="hidden"
              @change="onAvatarPicked"
            />
          </div>

          <div
            class="mt-3 h-[420px] overflow-hidden rounded-lg border border-[var(--ec-field-border)]"
            :class="{ 'pointer-events-none opacity-70': !canEdit }"
          >
            <MarkdownEditor
              v-model="form.systemPrompt"
              placeholder="系统提示词：角色、边界、做事方式"
            />
          </div>
        </section>

        <aside class="rail">
          <section class="rounded-xl border border-[var(--ec-border)] ec-skin-raised p-4">
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="flex min-w-0 items-center gap-2 rounded text-left"
                :aria-expanded="openSections.tools"
                @click="toggleSection('tools')"
              >
                <span class="w-3.5 shrink-0 text-xs text-[var(--ec-fg-muted)]">{{
                  openSections.tools ? '▾' : '▸'
                }}</span>
                <h2 class="text-sm font-medium">工具</h2>
                <span
                  class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                  >{{ toolIds.length }}</span
                >
              </button>
              <div class="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  class="h-7 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_10%,transparent)] px-2 text-xs text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-40"
                  :disabled="!canEdit"
                  @click="openToolPicker"
                >
                  绑定
                </button>
              </div>
            </div>

            <ul v-if="openSections.tools && boundTools.length" class="mt-3 space-y-2">
              <li v-for="tool in boundTools" :key="tool.id" class="relative">
                <div
                  class="rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] p-2.5 pr-12"
                >
                  <div class="flex items-center gap-2">
                    <span class="truncate font-mono text-[13px] font-semibold">{{
                      tool.name
                    }}</span>
                    <span
                      class="shrink-0 rounded-full px-1.5 text-[11px]"
                      :class="protocolTagClass(tool.protocol)"
                      >{{ protocolLabel(tool.protocol) }}</span
                    >
                  </div>
                  <p class="truncate text-xs text-[var(--ec-fg-muted)]">
                    {{ tool.description || '无说明' }}
                  </p>
                  <p class="truncate font-mono text-xs text-[var(--ec-fg-muted)]">
                    {{ toolWhere(tool) }} · {{ countParams(tool.parameters) }} 个参数
                  </p>
                </div>
                <button
                  v-if="canEdit"
                  type="button"
                  class="absolute right-1 top-1.5 h-6 rounded px-1.5 text-xs text-[var(--ec-danger)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)]"
                  @click="toggleTool(tool.id, false)"
                >
                  解绑
                </button>
              </li>
            </ul>
            <p v-else-if="openSections.tools" class="mt-3 text-[11px] text-[var(--ec-fg-muted)]">
              在工具库维护工具，再在这里绑定给智能体。
            </p>
          </section>

          <section class="rounded-xl border border-[var(--ec-border)] ec-skin-raised p-4">
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="flex min-w-0 items-center gap-2 rounded text-left"
                :aria-expanded="openSections.connectors"
                @click="toggleSection('connectors')"
              >
                <span class="w-3.5 shrink-0 text-xs text-[var(--ec-fg-muted)]">{{
                  openSections.connectors ? '▾' : '▸'
                }}</span>
                <h2 class="text-sm font-medium">连接器</h2>
                <span
                  class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                  >{{ mcpServerIds.length }}</span
                >
              </button>
              <div class="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  class="h-7 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_10%,transparent)] px-2 text-xs text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-40"
                  :disabled="!canEdit"
                  @click="openMcpPicker"
                >
                  绑定
                </button>
              </div>
            </div>

            <ul v-if="openSections.connectors && boundMcpServers.length" class="mt-3 space-y-2">
              <li v-for="server in boundMcpServers" :key="server.id" class="relative">
                <div
                  class="rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] p-2.5 pr-12"
                >
                  <div class="flex items-center gap-2">
                    <span class="truncate font-mono text-[13px] font-semibold">{{
                      server.name
                    }}</span>
                    <span
                      class="shrink-0 rounded-full px-1.5 text-[11px]"
                      :class="
                        server.enabled
                          ? 'bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] text-[var(--ec-success)]'
                          : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
                      "
                      >{{ server.enabled ? '已启用' : '已停用' }}</span
                    >
                  </div>
                  <p class="truncate font-mono text-xs text-[var(--ec-fg-muted)]">
                    {{ server.slug }} · {{ server.toolCount }} 个工具
                  </p>
                </div>
                <button
                  v-if="canEdit"
                  type="button"
                  class="absolute right-1 top-1.5 h-6 rounded px-1.5 text-xs text-[var(--ec-danger)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)]"
                  @click="toggleMcpServer(server.id, false)"
                >
                  解绑
                </button>
              </li>
            </ul>
            <p
              v-else-if="openSections.connectors"
              class="mt-3 text-[11px] text-[var(--ec-fg-muted)]"
            >
              在连接器页接入 MCP Server，再在这里整台绑定给智能体。
            </p>
          </section>

          <section class="rounded-xl border border-[var(--ec-border)] ec-skin-raised p-4">
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="flex min-w-0 items-center gap-2 rounded text-left"
                :aria-expanded="openSections.skills"
                @click="toggleSection('skills')"
              >
                <span class="w-3.5 shrink-0 text-xs text-[var(--ec-fg-muted)]">{{
                  openSections.skills ? '▾' : '▸'
                }}</span>
                <h2 class="text-sm font-medium">技能</h2>
                <span
                  class="rounded-full bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] px-1.5 text-[11px] text-[var(--ec-fg-muted)]"
                  >{{ skillIds.length }}</span
                >
              </button>
              <div class="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  class="h-7 rounded-md border border-[color-mix(in_srgb,var(--ec-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--ec-accent)_10%,transparent)] px-2 text-xs text-[var(--ec-accent)] hover:brightness-110 disabled:opacity-40"
                  :disabled="!canEdit"
                  @click="openSkillPicker"
                >
                  绑定
                </button>
              </div>
            </div>

            <ul v-if="openSections.skills && boundSkills.length" class="mt-3 space-y-2">
              <li v-for="skill in boundSkills" :key="skill.id" class="relative">
                <div
                  class="rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] p-2.5 pr-12"
                >
                  <div class="flex items-center gap-2">
                    <span class="truncate text-[13px] font-semibold">{{ skill.name }}</span>
                    <span class="shrink-0 font-mono text-xs text-[var(--ec-fg-muted)]"
                      >#{{ skill.id }}</span
                    >
                    <span
                      class="shrink-0 rounded-full px-1.5 text-[11px]"
                      :class="protocolTagClass(skill.protocol)"
                      >{{ protocolLabel(skill.protocol) }}</span
                    >
                  </div>
                  <p class="truncate text-xs text-[var(--ec-fg-muted)]">
                    {{ skill.description || '无说明' }}
                  </p>
                  <p class="truncate font-mono text-xs text-[var(--ec-fg-muted)]">
                    {{ skillWhere(skill) }}
                  </p>
                </div>
                <button
                  v-if="canEdit"
                  type="button"
                  class="absolute right-1 top-1.5 h-6 rounded px-1.5 text-xs text-[var(--ec-danger)] hover:bg-[color-mix(in_srgb,var(--ec-danger)_10%,transparent)]"
                  @click="toggleSkill(skill.id, false)"
                >
                  解绑
                </button>
              </li>
            </ul>
            <p v-else-if="openSections.skills" class="mt-3 text-[11px] text-[var(--ec-fg-muted)]">
              在技能库维护技能，再在这里绑定。对话里用 /skill:数字id 调用。
            </p>
          </section>
        </aside>
      </div>
    </div>

    <!-- 包自带配置界面 -->
    <PackageConfigDialog v-model:show="packageDialog" :pkg="installedPackage" />

    <!-- 连接器绑定选择器 -->
    <UiDialog v-model:show="mcpPicker" title="绑定连接器" width="560px">
      <p class="mb-2.5 text-[11px] text-[var(--ec-fg-muted)]">
        整台绑定：连接器目录里的工具全部挂载，客户端增删工具时自动跟随。
      </p>
      <div class="max-h-[420px] min-h-[60px] space-y-1 overflow-y-auto">
        <label
          v-for="server in libraryMcpServers"
          :key="server.id"
          class="flex cursor-pointer items-center gap-2.5 rounded-md border border-[var(--ec-border)] px-2.5 py-2 hover:border-[var(--ec-accent)]"
        >
          <input
            type="checkbox"
            class="h-4 w-4 shrink-0 accent-[var(--ec-accent)]"
            :checked="mcpServerIds.includes(server.id)"
            @change="onMcpCheck(server.id, $event)"
          />
          <span class="shrink-0 font-mono text-[13px] font-semibold">{{ server.name }}</span>
          <span
            class="shrink-0 rounded-full px-1.5 text-[11px]"
            :class="
              server.enabled
                ? 'bg-[color-mix(in_srgb,var(--ec-success)_14%,transparent)] text-[var(--ec-success)]'
                : 'bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] text-[var(--ec-fg-muted)]'
            "
            >{{ server.toolCount }} 个工具</span
          >
          <span class="min-w-0 flex-1 truncate text-xs text-[var(--ec-fg-muted)]">{{
            server.description || server.slug
          }}</span>
        </label>
        <p v-if="libraryLoading" class="py-2 text-xs text-[var(--ec-fg-muted)]">正在读取连接器…</p>
        <p v-else-if="!libraryMcpServers.length" class="py-2 text-xs text-[var(--ec-fg-muted)]">
          还没接入连接器，先去连接器页添加 MCP Server。
        </p>
      </div>
      <template #footer>
        <button
          type="button"
          class="h-8 rounded-md border border-[var(--ec-field-border)] px-3 text-sm hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="mcpPicker = false"
        >
          取消
        </button>
        <button
          type="button"
          class="h-8 rounded-md bg-[var(--ec-accent)] px-3 text-sm text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
          :disabled="bindingSaving"
          @click="confirmMcpBinding"
        >
          {{ bindingSaving ? '保存中…' : '保存绑定' }}
        </button>
      </template>
    </UiDialog>

    <!-- 工具绑定选择器 -->
    <UiDialog v-model:show="toolPicker" title="绑定工具" width="560px">
      <p class="mb-2.5 text-[11px] text-[var(--ec-fg-muted)]">
        勾选要绑定的工具；工具本体在工具库维护，MCP 工具请到「连接器」绑定。
      </p>
      <div class="max-h-[420px] min-h-[60px] space-y-1 overflow-y-auto">
        <label
          v-for="tool in plainTools"
          :key="tool.id"
          class="flex cursor-pointer items-center gap-2.5 rounded-md border border-[var(--ec-border)] px-2.5 py-2 hover:border-[var(--ec-accent)]"
        >
          <input
            type="checkbox"
            class="h-4 w-4 shrink-0 accent-[var(--ec-accent)]"
            :checked="toolIds.includes(tool.id)"
            @change="onToolCheck(tool.id, $event)"
          />
          <span class="shrink-0 font-mono text-[13px] font-semibold">{{ tool.name }}</span>
          <span
            class="shrink-0 rounded-full px-1.5 text-[11px]"
            :class="protocolTagClass(tool.protocol)"
            >{{ protocolLabel(tool.protocol) }}</span
          >
          <span class="min-w-0 flex-1 truncate text-xs text-[var(--ec-fg-muted)]">{{
            tool.description || '无说明'
          }}</span>
        </label>
        <p v-if="libraryLoading" class="py-2 text-xs text-[var(--ec-fg-muted)]">正在读取能力库…</p>
        <p v-else-if="!plainTools.length" class="py-2 text-xs text-[var(--ec-fg-muted)]">
          工具库还是空的，先去维护工具；MCP 工具在「连接器」里整台绑定。
        </p>
      </div>
      <template #footer>
        <button
          type="button"
          class="h-8 rounded-md border border-[var(--ec-field-border)] px-3 text-sm hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="toolPicker = false"
        >
          取消
        </button>
        <button
          type="button"
          class="h-8 rounded-md bg-[var(--ec-accent)] px-3 text-sm text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
          :disabled="bindingSaving"
          @click="confirmToolBinding"
        >
          {{ bindingSaving ? '保存中…' : '保存绑定' }}
        </button>
      </template>
    </UiDialog>

    <!-- 技能绑定选择器 -->
    <UiDialog v-model:show="skillPicker" title="绑定技能" width="560px">
      <p class="mb-2.5 text-[11px] text-[var(--ec-fg-muted)]">
        勾选要绑定的技能；技能本体在技能库维护。
      </p>
      <div class="max-h-[420px] min-h-[60px] space-y-1 overflow-y-auto">
        <label
          v-for="skill in librarySkills"
          :key="skill.id"
          class="flex cursor-pointer items-center gap-2.5 rounded-md border border-[var(--ec-border)] px-2.5 py-2 hover:border-[var(--ec-accent)]"
        >
          <input
            type="checkbox"
            class="h-4 w-4 shrink-0 accent-[var(--ec-accent)]"
            :checked="skillIds.includes(skill.id)"
            @change="onSkillCheck(skill.id, $event)"
          />
          <span class="shrink-0 text-[13px] font-semibold">{{ skill.name }}</span>
          <span
            class="shrink-0 rounded-full px-1.5 text-[11px]"
            :class="protocolTagClass(skill.protocol)"
            >{{ protocolLabel(skill.protocol) }}</span
          >
          <span class="min-w-0 flex-1 truncate text-xs text-[var(--ec-fg-muted)]">{{
            skill.description || '无说明'
          }}</span>
        </label>
        <p v-if="libraryLoading" class="py-2 text-xs text-[var(--ec-fg-muted)]">正在读取能力库…</p>
        <p v-else-if="!librarySkills.length" class="py-2 text-xs text-[var(--ec-fg-muted)]">
          技能库还是空的，先去维护技能。
        </p>
      </div>
      <template #footer>
        <button
          type="button"
          class="h-8 rounded-md border border-[var(--ec-field-border)] px-3 text-sm hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="skillPicker = false"
        >
          取消
        </button>
        <button
          type="button"
          class="h-8 rounded-md bg-[var(--ec-accent)] px-3 text-sm text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
          :disabled="bindingSaving"
          @click="confirmSkillBinding"
        >
          {{ bindingSaving ? '保存中…' : '保存绑定' }}
        </button>
      </template>
    </UiDialog>

    <!-- 未保存修改时离开 -->
    <UiDialog
      :show="leaveOpen"
      title="离开页面"
      width="420px"
      @update:show="(value: boolean) => (!value ? answerLeave(false) : undefined)"
    >
      <p class="text-sm">基本信息有未保存的修改。</p>
      <template #footer>
        <button
          type="button"
          class="h-8 rounded-md border border-[var(--ec-field-border)] px-3 text-sm hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]"
          @click="answerLeave(false)"
        >
          继续编辑
        </button>
        <button
          type="button"
          class="h-8 rounded-md bg-[var(--ec-accent)] px-3 text-sm text-[var(--ec-on-accent)] hover:brightness-110"
          @click="answerLeave(true)"
        >
          离开
        </button>
      </template>
    </UiDialog>
  </div>
</template>

<style scoped>
.studio-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 16px;
  align-items: start;
}

.identity {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 110px;
  gap: 10px;
}

.rail {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

@media (max-width: 980px) {
  .studio-grid {
    grid-template-columns: 1fr;
  }
}
</style>
