<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import MarkdownBody from '@/views/chat/components/MarkdownBody.vue'
import {
  deleteSkillFile,
  getLibrarySkill,
  listSkillFiles,
  readSkillFile,
  saveSkillFile,
  updateLibrarySkill,
  uploadSkillFiles,
  type LibrarySkill,
  type LibrarySkillBody,
  type LibrarySkillFile
} from '@/api/library'
import SkillFormDialog from './SkillFormDialog.vue'
import { PROTOCOL_LABELS } from './rules'

/**
 * 技能详情：服务端技能是「文件面板 + 预览/编辑」，客户端 / HTTP 技能展示配置。
 * SKILL.md 是技能入口，保存它会同步回数据库正文；入口文件不可删除。
 */

const props = defineProps<{
  skillId: number
  /** 同库里其它技能的名字，编辑基本信息时查重。 */
  takenNames: string[]
}>()

const emit = defineEmits<{
  back: []
  changed: []
}>()

const message = useMessage()
const dialog = useDialog()

const loading = ref(false)
const failed = ref(false)
const skill = ref<LibrarySkill | null>(null)
const files = ref<LibrarySkillFile[]>([])

const activePath = ref('')
const content = ref('')
const baseline = ref('')
const fileLoading = ref(false)
const saving = ref(false)
const editing = ref(false)

const isServer = computed(() => skill.value?.protocol === 'server')
const canEdit = computed(() => !!skill.value && !skill.value.isGlobal)
const dirty = computed(() => editing.value && content.value !== baseline.value)
const isMarkdown = computed(() => /\.(md|markdown)$/i.test(activePath.value))

const protocolLabel = computed(
  () => PROTOCOL_LABELS[skill.value?.protocol ?? ''] ?? skill.value?.protocol ?? ''
)

// ---------- 文件树（默认全展开的缩进列表） ----------

interface TreeRow {
  label: string
  path: string
  depth: number
  isDir: boolean
}

const treeRows = computed<TreeRow[]>(() => {
  const sorted = [...files.value].sort((a, b) => {
    if (a.path === 'SKILL.md') return -1
    if (b.path === 'SKILL.md') return 1
    return a.path.localeCompare(b.path)
  })
  const rows: TreeRow[] = []
  const seenDirs = new Set<string>()
  for (const file of sorted) {
    const parts = file.path.split('/')
    for (let i = 0; i < parts.length - 1; i += 1) {
      const prefix = parts.slice(0, i + 1).join('/')
      if (seenDirs.has(prefix)) continue
      seenDirs.add(prefix)
      rows.push({ label: parts[i], path: `${prefix}/`, depth: i, isDir: true })
    }
    rows.push({
      label: parts[parts.length - 1],
      path: file.path,
      depth: parts.length - 1,
      isDir: false
    })
  }
  return rows
})

// ---------- front matter ----------

interface FrontMatterItem {
  key: string
  value: string
}

/** SKILL.md 顶部的 YAML front matter 单独解析，避免被渲染成分隔线/标题。 */
function splitFrontMatter(raw: string): { items: FrontMatterItem[]; body: string } {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw)
  if (!match) return { items: [], body: raw }
  const items: FrontMatterItem[] = []
  let key = ''
  let buf: string[] = []
  const flush = (): void => {
    if (key) items.push({ key, value: buf.join('\n').trim() })
  }
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(line)
    if (kv) {
      flush()
      key = kv[1]
      buf = [kv[2] ?? '']
    } else if (key && line.trim()) {
      buf.push(line.trim())
    }
  }
  flush()
  return { items, body: raw.slice(match[0].length) }
}

const parsed = computed(() => splitFrontMatter(content.value))
const frontMatter = computed(() => (isMarkdown.value ? parsed.value.items : []))

// ---------- 加载 ----------

async function loadSkill(): Promise<void> {
  loading.value = true
  failed.value = false
  try {
    skill.value = await getLibrarySkill(props.skillId)
    if (skill.value.protocol === 'server') {
      await loadFiles()
      const first = files.value.find((file) => file.path === 'SKILL.md') ?? files.value[0]
      if (first) await openFile(first.path, true)
    }
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

async function loadFiles(): Promise<void> {
  const resp = await listSkillFiles(props.skillId)
  files.value = resp.files
}

async function openFile(path: string, force = false): Promise<void> {
  if (path === activePath.value && !force) return
  if (dirty.value && !force) {
    dialog.warning({
      title: '未保存',
      content: '当前文件有未保存修改，切换后丢失。继续？',
      positiveText: '继续',
      danger: true,
      onPositiveClick: () => openFile(path, true)
    })
    return
  }
  fileLoading.value = true
  try {
    const resp = await readSkillFile(props.skillId, path)
    activePath.value = resp.path
    content.value = resp.content
    baseline.value = resp.content
    editing.value = false
  } catch (err) {
    message.error(err instanceof Error ? err.message : '读取文件失败')
  } finally {
    fileLoading.value = false
  }
}

function onRowClick(row: TreeRow): void {
  if (row.isDir) return
  void openFile(row.path)
}

function startEdit(): void {
  if (!activePath.value) {
    message.warning('先选择一个文件')
    return
  }
  editing.value = true
}

function cancelEdit(): void {
  if (dirty.value) {
    dialog.warning({
      title: '取消编辑',
      content: '放弃未保存的修改？',
      positiveText: '放弃',
      danger: true,
      onPositiveClick: () => {
        content.value = baseline.value
        editing.value = false
      }
    })
    return
  }
  editing.value = false
}

async function save(): Promise<void> {
  if (!activePath.value) return
  saving.value = true
  try {
    await saveSkillFile(props.skillId, activePath.value, content.value)
    baseline.value = content.value
    editing.value = false
    message.success('文件已保存')
    await loadFiles()
    if (activePath.value === 'SKILL.md') {
      skill.value = await getLibrarySkill(props.skillId)
      emit('changed')
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存文件失败')
  } finally {
    saving.value = false
  }
}

// ---------- 新建 / 上传 / 删除文件 ----------

const newFileOpen = ref(false)
const newFilePath = ref('')
const newFileBusy = ref(false)

function openNewFile(): void {
  newFilePath.value = ''
  newFileOpen.value = true
}

async function confirmNewFile(): Promise<void> {
  const path = newFilePath.value.trim().replace(/^\/+/, '')
  if (!path) {
    message.warning('请填写文件名，如 references/style.md')
    return
  }
  newFileBusy.value = true
  try {
    await saveSkillFile(props.skillId, path, '')
    newFileOpen.value = false
    await loadFiles()
    await openFile(path, true)
    editing.value = true
  } catch (err) {
    message.error(err instanceof Error ? err.message : '新建文件失败')
  } finally {
    newFileBusy.value = false
  }
}

const uploadInput = ref<HTMLInputElement | null>(null)
const uploadDir = ref('')

function openUpload(dir: string): void {
  uploadDir.value = dir
  uploadInput.value?.click()
}

async function onUploadChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  if (!picked.length) return
  try {
    await uploadSkillFiles(props.skillId, uploadDir.value, picked)
    message.success(`已上传 ${picked.length} 个文件`)
    await loadFiles()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '上传文件失败')
  }
}

function removeFile(path: string): void {
  dialog.warning({
    title: '删除确认',
    content: `确定删除文件「${path}」？`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      try {
        await deleteSkillFile(props.skillId, path)
        message.success('文件已删除')
        if (activePath.value === path) {
          activePath.value = ''
          content.value = ''
          baseline.value = ''
          editing.value = false
        }
        await loadFiles()
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除文件失败')
      }
    }
  })
}

// ---------- 基本信息 ----------

const settingsOpen = ref(false)
const settingsBusy = ref(false)

async function onSaveSettings(body: LibrarySkillBody): Promise<void> {
  settingsBusy.value = true
  try {
    skill.value = await updateLibrarySkill(props.skillId, body)
    settingsOpen.value = false
    message.success('技能已更新')
    emit('changed')
    if (skill.value.protocol === 'server') {
      await loadFiles()
      if (activePath.value) await openFile(activePath.value, true)
      else if (files.value.length) await openFile(files.value[0].path, true)
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新技能失败')
  } finally {
    settingsBusy.value = false
  }
}

function goBack(): void {
  if (dirty.value) {
    dialog.warning({
      title: '未保存',
      content: '有未保存的文件修改，离开将丢失。确定离开？',
      positiveText: '离开',
      danger: true,
      onPositiveClick: () => emit('back')
    })
    return
  }
  emit('back')
}

watch(
  () => props.skillId,
  () => {
    activePath.value = ''
    content.value = ''
    baseline.value = ''
    editing.value = false
    void loadSkill()
  }
)

onMounted(() => {
  void loadSkill()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div
      class="window-drag flex shrink-0 items-center gap-2 border-b border-[var(--ec-border)] px-5 py-2.5"
    >
      <button
        type="button"
        class="shrink-0 rounded-md px-1.5 py-0.5 text-sm text-[var(--ec-fg-muted)] hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] hover:text-[var(--ec-fg)]"
        @click="goBack"
      >
        ← 技能库
      </button>
      <p class="min-w-0 flex-1 truncate text-sm font-medium">
        {{ skill?.name || '技能详情' }}
        <span v-if="skill" class="ml-1.5 text-xs font-normal text-[var(--ec-fg-muted)]">
          {{ protocolLabel }}协议
        </span>
      </p>
      <UiButton v-if="canEdit && skill" size="small" class="shrink-0" @click="settingsOpen = true">
        基本设置
      </UiButton>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-5 pb-4 pt-3">
      <p v-if="loading" class="py-3 text-xs text-[var(--ec-fg-muted)]">正在加载技能…</p>
      <p v-else-if="failed || !skill" class="py-3 text-xs text-[var(--ec-danger)]">
        技能加载失败，
        <button type="button" class="underline" @click="loadSkill">重试</button>
      </p>

      <!-- 服务端技能：文件面板 + 预览/编辑 -->
      <div v-else-if="isServer" class="flex h-full min-h-0 gap-3">
        <aside
          class="flex w-[220px] shrink-0 flex-col rounded-xl border border-[var(--ec-border)] p-3"
        >
          <div class="flex items-center gap-1">
            <span class="flex-1 text-xs font-semibold">文件</span>
            <template v-if="canEdit">
              <button
                type="button"
                class="rounded-md px-1 text-xs text-[var(--ec-accent)] hover:underline"
                @click="openNewFile"
              >
                新建
              </button>
              <button
                type="button"
                class="rounded-md px-1 text-xs text-[var(--ec-accent)] hover:underline"
                @click="openUpload('')"
              >
                上传
              </button>
            </template>
          </div>
          <div class="mt-2 min-h-0 flex-1 overflow-auto">
            <div
              v-for="row in treeRows"
              :key="row.path"
              class="group flex items-center gap-1 rounded-md py-1 pr-1 text-[13px]"
              :class="[
                row.isDir
                  ? 'text-[var(--ec-fg-muted)]'
                  : 'cursor-pointer hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)]',
                !row.isDir && row.path === activePath
                  ? 'bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)] text-[var(--ec-fg)]'
                  : ''
              ]"
              :style="{ paddingLeft: `${row.depth * 14 + 6}px` }"
              @click="onRowClick(row)"
            >
              <span class="min-w-0 flex-1 truncate" :title="row.path">
                {{ row.isDir ? `${row.label}/` : row.label }}
              </span>
              <button
                v-if="row.isDir && canEdit"
                type="button"
                class="hidden shrink-0 rounded px-1 text-[11px] text-[var(--ec-accent)] group-hover:inline"
                title="上传文件到这个目录"
                @click.stop="openUpload(row.path)"
              >
                上传
              </button>
              <button
                v-if="!row.isDir && canEdit && row.path !== 'SKILL.md'"
                type="button"
                class="hidden shrink-0 rounded px-1 text-[11px] text-[var(--ec-fg-muted)] group-hover:inline hover:text-[var(--ec-danger)]"
                aria-label="删除文件"
                @click.stop="removeFile(row.path)"
              >
                ×
              </button>
            </div>
            <p v-if="treeRows.length === 0" class="text-xs text-[var(--ec-fg-muted)]">
              还没有文件，先新建 SKILL.md 或上传目录内容。
            </p>
          </div>
          <p
            v-if="skill.folder"
            class="mt-2 border-t border-dashed border-[var(--ec-border)] pt-2 font-mono text-[11px] text-[var(--ec-fg-muted)]"
          >
            data/skills/{{ skill.folder }}/
          </p>
        </aside>

        <section
          class="flex min-w-0 flex-1 flex-col rounded-xl border border-[var(--ec-border)] p-3"
        >
          <div class="flex shrink-0 items-center gap-2">
            <span class="min-w-0 flex-1 truncate font-mono text-xs text-[var(--ec-fg-muted)]">
              {{ activePath || '未选择文件' }}
            </span>
            <span v-if="dirty" class="shrink-0 text-xs text-[var(--ec-attention)]">未保存</span>
            <template v-if="editing">
              <UiButton size="small" :disabled="saving" @click="cancelEdit">取消</UiButton>
              <UiButton
                size="small"
                type="primary"
                :loading="saving"
                :disabled="!activePath || !dirty"
                @click="save"
              >
                保存
              </UiButton>
            </template>
            <UiButton
              v-else-if="canEdit"
              size="small"
              :disabled="!activePath || fileLoading"
              @click="startEdit"
            >
              编辑
            </UiButton>
          </div>
          <div class="mt-2 min-h-0 flex-1 overflow-auto">
            <p v-if="fileLoading" class="py-3 text-xs text-[var(--ec-fg-muted)]">正在读取文件…</p>
            <template v-else-if="activePath">
              <UiTextarea
                v-if="editing"
                v-model="content"
                :rows="20"
                class="font-mono"
                placeholder="技能说明。对话中模型通过 skill_call 读取本文件。"
              />
              <template v-else-if="isMarkdown">
                <dl
                  v-if="frontMatter.length"
                  class="mb-4 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-md border-l-2 border-[var(--ec-accent)] bg-[color-mix(in_srgb,var(--ec-fg)_5%,transparent)] px-3 py-2 text-xs"
                >
                  <template v-for="item in frontMatter" :key="item.key">
                    <dt class="font-mono text-[var(--ec-fg-muted)]">{{ item.key }}</dt>
                    <dd class="break-words">{{ item.value }}</dd>
                  </template>
                </dl>
                <MarkdownBody :content="parsed.body" />
              </template>
              <pre v-else class="whitespace-pre-wrap break-words font-mono text-xs leading-6">{{
                content
              }}</pre>
            </template>
            <div v-else class="py-8 text-center text-xs text-[var(--ec-fg-muted)]">
              <p>选择左侧文件</p>
              <p class="mt-1">SKILL.md 是技能入口，对话中默认读取它。</p>
            </div>
          </div>
        </section>
      </div>

      <!-- 客户端 / HTTP 技能：展示配置 -->
      <div v-else class="max-w-xl rounded-xl border border-[var(--ec-border)] p-4">
        <h2 class="text-sm font-semibold">技能配置</h2>
        <dl class="mt-3 grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-[13px]">
          <dt class="text-[var(--ec-fg-muted)]">目录</dt>
          <dd class="break-all font-mono text-xs leading-5">{{ skill.folder || '—' }}</dd>
          <dt class="text-[var(--ec-fg-muted)]">HTTP URL</dt>
          <dd class="break-all font-mono text-xs leading-5">{{ skill.http?.url || '—' }}</dd>
          <dt class="text-[var(--ec-fg-muted)]">绑定智能体</dt>
          <dd>{{ skill.usedBy }} 个</dd>
        </dl>
        <UiButton v-if="canEdit" size="small" class="mt-3" @click="settingsOpen = true">
          编辑配置
        </UiButton>
      </div>
    </div>

    <input ref="uploadInput" type="file" multiple hidden @change="onUploadChange" />

    <UiDialog
      v-model:show="newFileOpen"
      title="新建文件"
      width="420px"
      :close-on-esc="!newFileBusy"
    >
      <UiField v-model="newFilePath" placeholder="references/style.md" />
      <template #footer>
        <UiButton size="small" :disabled="newFileBusy" @click="newFileOpen = false">
          取消
        </UiButton>
        <UiButton size="small" type="primary" :loading="newFileBusy" @click="confirmNewFile">
          创建
        </UiButton>
      </template>
    </UiDialog>

    <SkillFormDialog
      v-model:show="settingsOpen"
      :initial="skill"
      :taken-names="takenNames"
      :busy="settingsBusy"
      @save="onSaveSettings"
    />
  </div>
</template>
