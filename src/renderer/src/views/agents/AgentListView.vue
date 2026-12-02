<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import RefreshIcon from '@/components/icons/RefreshIcon.vue'
import TrashTaperedIcon from '@/components/icons/TrashTaperedIcon.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import UiAvatar from '@/components/ui/UiAvatar.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import { createAgent, makeAgentId, removeAgent } from '@/api/agents'
import { listServerAgents, type AgentItem } from '@/api/catalog'
import { ensureClientId } from '@/lib/clientId'

/**
 * 智能体列表：数据全在服务端，当前账号下的智能体都可编辑/删除；
 * clientId 为空只表示它在控制台创建、对本账号各客户端共享，不影响归属。
 */

const router = useRouter()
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
    agents.value = await listServerAgents()
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取服务端智能体失败'
  } finally {
    loading.value = false
  }
}

function openConfig(agent: AgentItem): void {
  void router.push(`/agents/${agent.id}/config`)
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
        await removeAgent(agent.id)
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
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      class="window-drag flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium">全部智能体</p>
      </div>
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
            <UiAvatar :name="agent.name" :image="agent.avatar" :size="36" />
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
  </div>
</template>
