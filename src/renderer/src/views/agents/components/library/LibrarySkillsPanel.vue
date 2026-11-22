<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiMenu from '@/components/ui/UiMenu.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import {
  createLibrarySkill,
  deleteLibrarySkill,
  downloadSkillZip,
  importSkillZip,
  listLibrarySkills,
  type LibrarySkill,
  type LibrarySkillBody
} from '@/api/library'
import SkillFormDialog from './SkillFormDialog.vue'
import SkillDetailPanel from './SkillDetailPanel.vue'
import ExternalSkillImportDialog from './ExternalSkillImportDialog.vue'
import { PROTOCOL_LABELS, skillWhere } from './rules'

/**
 * 服务端技能库（当前账号自己的条目）。
 * 新建只开放客户端 / HTTP；服务端技能由 zip 或目录导入产生，正文与附件在详情页维护。
 */

const props = defineProps<{
  loggedIn: boolean
}>()

const emit = defineEmits<{
  count: [value: number]
}>()

const message = useMessage()
const dialog = useDialog()

const loading = ref(false)
const failed = ref(false)
const saving = ref(false)
const importing = ref(false)
const downloadingId = ref(0)
const skills = ref<LibrarySkill[]>([])
const keyword = ref('')

const formOpen = ref(false)
/** 打开详情的技能 ID；0 表示列表视角。 */
const detailId = ref(0)

/** 只展示当前账号自己的技能：管理员维护的全局技能留给后台。 */
const ownSkills = computed(() => skills.value.filter((item) => !item.isGlobal))

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return ownSkills.value
  return ownSkills.value.filter((item) =>
    [item.name, item.description, item.protocol, item.folder].join('\n').toLowerCase().includes(kw)
  )
})

const takenNames = computed(() =>
  ownSkills.value.filter((item) => item.id !== detailId.value).map((item) => item.name)
)

watch(ownSkills, (list) => emit('count', list.length), { immediate: true })

watch(
  () => props.loggedIn,
  (loggedIn) => {
    if (loggedIn) void load()
    else {
      skills.value = []
      detailId.value = 0
    }
  }
)

onMounted(() => {
  if (props.loggedIn) void load()
})

async function load(): Promise<void> {
  loading.value = true
  failed.value = false
  try {
    skills.value = await listLibrarySkills()
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  formOpen.value = true
}

async function onCreate(body: LibrarySkillBody): Promise<void> {
  saving.value = true
  try {
    const created = await createLibrarySkill(body)
    message.success('技能已创建')
    formOpen.value = false
    await load()
    // 新建后直接进入详情页继续维护。
    if (created.id) detailId.value = created.id
  } catch (err) {
    message.error(err instanceof Error ? err.message : '创建技能失败')
  } finally {
    saving.value = false
  }
}

function remove(skill: LibrarySkill): void {
  const content =
    skill.usedBy > 0
      ? `技能「${skill.name}」正被 ${skill.usedBy} 个智能体引用，删除后这些智能体将失去该技能。确定删除？`
      : `确定删除技能「${skill.name}」？`
  dialog.warning({
    title: '删除确认',
    content,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      try {
        await deleteLibrarySkill(skill.id)
        message.success('技能已删除')
        await load()
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除技能失败')
      }
    }
  })
}

// ---------- 导入 / 下载 ----------

const zipInput = ref<HTMLInputElement | null>(null)

/** 外部技能导入：'claude' / 'opencode'，空串表示面板关闭。 */
const externalSource = ref<'' | 'claude' | 'opencode'>('')

const importMenuOptions = [
  { key: 'zip', label: '导入压缩包（zip）' },
  { key: 'claude', label: '从 Claude Code 导入' },
  { key: 'opencode', label: '从 OpenCode 导入' }
]

function onImportMenuSelect(key: string | number): void {
  if (key === 'zip') zipInput.value?.click()
  else if (key === 'claude' || key === 'opencode') externalSource.value = key
}

async function onImportChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  if (!picked.length) return
  importing.value = true
  try {
    const result = await importSkillZip(picked[0])
    message.success(`已导入「${result.skill.name}」，共 ${result.fileCount} 个文件`)
    await load()
    if (result.skill.id) detailId.value = result.skill.id
  } catch (err) {
    message.error(err instanceof Error ? err.message : '导入技能失败')
  } finally {
    importing.value = false
  }
}

async function download(skill: LibrarySkill): Promise<void> {
  if (downloadingId.value) return
  downloadingId.value = skill.id
  try {
    await downloadSkillZip(skill.id, skill.folder || skill.name)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '下载失败')
  } finally {
    downloadingId.value = 0
  }
}

function onDetailBack(): void {
  detailId.value = 0
  void load()
}

/** 外部技能导入成功后刷新列表，并跳到最后一个导入的技能详情。 */
function onExternalImported(skillId: number): void {
  void load()
  if (skillId) detailId.value = skillId
}
</script>

<template>
  <SkillDetailPanel
    v-if="detailId"
    :skill-id="detailId"
    :taken-names="takenNames"
    @back="onDetailBack"
    @changed="load"
  />

  <div v-else class="flex h-full min-h-0 flex-col">
    <div
      class="window-drag flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <p class="min-w-0 flex-1 truncate text-sm font-medium">技能库</p>
      <input
        v-model="keyword"
        type="search"
        placeholder="搜索技能"
        aria-label="搜索技能"
        class="h-7 w-44 rounded-md border border-[var(--ec-field-border)] bg-[var(--ec-field)] px-2 text-sm text-[var(--ec-fg)] outline-none"
      />
      <UiMenu :options="importMenuOptions" @select="onImportMenuSelect">
        <UiButton size="small" :disabled="!loggedIn || importing">导入</UiButton>
      </UiMenu>
      <UiButton size="small" :disabled="loading || !loggedIn" @click="load">刷新</UiButton>
      <UiButton size="small" type="primary" :disabled="!loggedIn" @click="openCreate">
        新建技能
      </UiButton>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 pb-4 pt-3">
      <p v-if="!loggedIn" class="py-3 text-xs text-[var(--ec-fg-muted)]">
        登录后可以维护服务端技能库。
      </p>
      <template v-else>
        <p class="mb-3 text-xs leading-5 text-[var(--ec-fg-muted)]">
          这里维护你自己创建的技能，智能体在服务端控制台绑定它们。导入 zip
          或技能目录会生成服务端技能；客户端技能的正文与脚本保存在本机目录里。
        </p>
        <p v-if="importing" class="mb-2 text-xs text-[var(--ec-attention)]">正在导入技能…</p>
        <p v-if="loading" class="py-3 text-xs text-[var(--ec-fg-muted)]">正在加载技能库…</p>
        <p v-else-if="failed" class="py-3 text-xs text-[var(--ec-danger)]">
          技能库加载失败，
          <button type="button" class="underline" @click="load">重试</button>
        </p>
        <template v-else>
          <table v-if="filtered.length" class="w-full border-collapse text-sm">
            <thead>
              <tr
                class="border-b border-[var(--ec-border)] text-left text-xs text-[var(--ec-fg-muted)]"
              >
                <th class="py-2 pr-3 font-medium">名称</th>
                <th class="py-2 pr-3 font-medium">协议</th>
                <th class="py-2 pr-3 font-medium">说明</th>
                <th class="py-2 pr-3 font-medium">位置 / URL</th>
                <th class="py-2 pr-3 text-center font-medium">引用</th>
                <th class="py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="skill in filtered"
                :key="skill.id"
                class="border-b border-[var(--ec-border)] align-top"
              >
                <td class="max-w-[180px] py-2 pr-3">
                  <span class="block truncate font-medium" :title="skill.name">
                    {{ skill.name }}
                  </span>
                </td>
                <td class="py-2 pr-3 text-xs text-[var(--ec-fg-muted)]">
                  {{ PROTOCOL_LABELS[skill.protocol] || skill.protocol }}
                </td>
                <td class="max-w-[260px] py-2 pr-3">
                  <span class="line-clamp-2 text-xs leading-5 text-[var(--ec-fg-muted)]">
                    {{ skill.description || '—' }}
                  </span>
                </td>
                <td class="max-w-[220px] py-2 pr-3">
                  <span
                    class="block truncate font-mono text-xs text-[var(--ec-fg-muted)]"
                    :title="skillWhere(skill)"
                  >
                    {{ skillWhere(skill) }}
                  </span>
                </td>
                <td class="py-2 pr-3 text-center text-xs">{{ skill.usedBy }}</td>
                <td class="py-2 text-right whitespace-nowrap">
                  <button
                    type="button"
                    class="rounded-md px-1.5 text-xs text-[var(--ec-accent)] hover:underline"
                    @click="detailId = skill.id"
                  >
                    查看
                  </button>
                  <button
                    type="button"
                    class="rounded-md px-1.5 text-xs text-[var(--ec-accent)] hover:underline disabled:opacity-40"
                    :disabled="downloadingId !== 0"
                    @click="download(skill)"
                  >
                    下载
                  </button>
                  <button
                    type="button"
                    class="rounded-md px-1.5 text-xs text-[var(--ec-fg-muted)] hover:text-[var(--ec-danger)]"
                    @click="remove(skill)"
                  >
                    删除
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="py-3 text-xs text-[var(--ec-fg-muted)]">
            {{
              keyword.trim() ? '没有匹配的技能' : '还没有技能，点「新建技能」或从「导入」菜单导入'
            }}
          </p>
        </template>
      </template>
    </div>

    <input
      ref="zipInput"
      type="file"
      accept=".zip,application/zip"
      hidden
      @change="onImportChange"
    />

    <ExternalSkillImportDialog
      v-if="externalSource"
      :show="true"
      :source="externalSource"
      @update:show="externalSource = ''"
      @imported="(result) => onExternalImported(result.skill.id)"
    />

    <SkillFormDialog
      v-model:show="formOpen"
      :initial="null"
      :taken-names="takenNames"
      :busy="saving"
      @save="onCreate"
    />
  </div>
</template>
