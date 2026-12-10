<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useDialog, useMessage } from '@/components/ui/feedback'
import { useSshStore } from '@/stores/sshStore'
import { testSshProfile } from '@/api/ssh'
import type { SshProfile } from '@shared/ssh'

/**
 * SSH 服务器管理弹窗：从终端「新建页签」下拉的「维护服务器…」打开。
 * 列表 + 连接 + 增删改 + 测试连接，一屏完成，没有独立维护页。
 * 「连接」直接发 pendingSsh 意图并切回对话页——SSH 页签的家在对话页的详情面板里。
 */
const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{
  'update:show': [value: boolean]
  /** 从列表里点「连接」：父级（DetailPanel）直接开 SSH 页签 */
  connect: [profileId: string]
}>()

const ssh = useSshStore()
const message = useMessage()
const confirmDialog = useDialog()

watch(
  () => props.show,
  (value) => {
    if (value) void ssh.refresh()
  },
  { immediate: true }
)

/** 弹窗内两层：列表 ↔ 编辑表单 */
const editorOpen = ref(false)
const testing = ref(false)
const testResult = ref('')
const saving = ref(false)
/** 编辑目标；null = 新建 */
const editingId = ref<string | null>(null)

const dialogTitle = computed(() =>
  editorOpen.value ? (editingId.value ? '编辑服务器' : '添加服务器') : '维护服务器'
)

const form = reactive({
  name: '',
  host: '',
  port: 22,
  username: 'root',
  authType: 'password' as 'password' | 'key',
  keyPath: '',
  password: '',
  keyPassphrase: ''
})

const formValid = computed(() => {
  return (
    form.name.trim() !== '' &&
    form.host.trim() !== '' &&
    form.username.trim() !== '' &&
    (form.authType === 'password' ? editingId.value !== null || form.password !== '' : true)
  )
})

function openCreate(): void {
  editingId.value = null
  Object.assign(form, {
    name: '',
    host: '',
    port: 22,
    username: 'root',
    authType: 'password' as const,
    keyPath: '',
    password: '',
    keyPassphrase: ''
  })
  testResult.value = ''
  editorOpen.value = true
}

function openEdit(profile: SshProfile): void {
  editingId.value = profile.id
  Object.assign(form, {
    name: profile.name,
    host: profile.host,
    port: profile.port,
    username: profile.username,
    authType: profile.authType,
    keyPath: profile.keyPath ?? '',
    // 机密不回填明文：留空表示沿用已存凭据
    password: '',
    keyPassphrase: ''
  })
  testResult.value = ''
  editorOpen.value = true
}

function backToList(): void {
  editorOpen.value = false
  void ssh.refresh()
}

function buildRequest() {
  return {
    id: editingId.value ?? undefined,
    name: form.name.trim(),
    host: form.host.trim(),
    port: form.port,
    username: form.username.trim(),
    authType: form.authType,
    keyPath: form.keyPath.trim() || undefined,
    password: form.password || undefined,
    keyPassphrase: form.keyPassphrase || undefined
  }
}

async function onTest(): Promise<void> {
  testing.value = true
  testResult.value = ''
  try {
    const result = await testSshProfile(buildRequest())
    testResult.value = result.ok
      ? `连接成功${result.fingerprint ? `（指纹 ${result.fingerprint.slice(0, 28)}…）` : ''}`
      : `连接失败：${result.error ?? '未知错误'}`
  } catch (err) {
    testResult.value = `连接失败：${err instanceof Error ? err.message : String(err)}`
  } finally {
    testing.value = false
  }
}

async function onSave(): Promise<void> {
  if (!formValid.value || saving.value) return
  saving.value = true
  try {
    await ssh.save(buildRequest())
    editorOpen.value = false
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    saving.value = false
  }
}

function onDelete(profile: SshProfile): void {
  confirmDialog.warning({
    title: '删除服务器',
    content: `确定删除「${profile.name}」（${profile.username}@${profile.host}）吗？正在连接的会话不受影响。`,
    positiveText: '删除',
    danger: true,
    onPositiveClick: async () => {
      try {
        await ssh.remove(profile.id)
      } catch (err) {
        message.error(err instanceof Error ? err.message : '删除失败')
      }
    }
  })
}

/** 连接：关弹窗，父级直接开 SSH 页签。 */
function onConnect(profile: SshProfile): void {
  emit('update:show', false)
  emit('connect', profile.id)
}

function fmtTime(ts?: number): string {
  if (!ts) return '从未连接'
  const date = new Date(ts)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}
</script>

<template>
  <!-- 区块: SSH 管理弹窗 · .ssh-manager -->
  <UiDialog
    :show="show"
    :title="dialogTitle"
    width="30rem"
    @update:show="emit('update:show', $event)"
  >
    <div class="ssh-manager flex flex-col gap-3">
      <template v-if="!editorOpen">
        <p v-if="ssh.error" class="ssh-manager__error">{{ ssh.error }}</p>
        <p v-else-if="!ssh.loading && ssh.profiles.length === 0" class="ssh-manager__empty">
          还没有服务器。添加一台，之后在下面的列表里点「连接」直接开 SSH 终端页签。
        </p>

        <div
          v-for="profile in ssh.profiles"
          :key="profile.id"
          class="ssh-manager__card flex items-center gap-3 rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas)] px-3 py-2.5"
        >
          <span class="ssh-manager__lamp" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm text-[var(--ec-fg)]">{{ profile.name }}</p>
            <p class="mt-0.5 truncate text-xs text-[var(--ec-fg-muted)]">
              {{ profile.username }}@{{ profile.host }}:{{ profile.port }} ·
              {{ profile.authType === 'key' ? '私钥' : '密码' }} ·
              {{ fmtTime(profile.lastConnectedAt) }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1.5">
            <button type="button" class="ssh-manager__connect" @click="onConnect(profile)">
              连接
            </button>
            <button
              type="button"
              class="ssh-manager__action"
              title="编辑"
              aria-label="编辑"
              @click="openEdit(profile)"
            >
              编辑
            </button>
            <button
              type="button"
              class="ssh-manager__action ssh-manager__action--danger"
              title="删除"
              aria-label="删除"
              @click="onDelete(profile)"
            >
              删除
            </button>
          </div>
        </div>

        <button type="button" class="ssh-manager__add" @click="openCreate">＋ 添加服务器</button>
      </template>

      <template v-else>
        <!-- 区块: SSH 编辑表单 · .ssh-manager-editor -->
        <div class="ssh-manager-editor flex flex-col gap-3">
          <label class="ssh-manager-editor__field">
            <span>名称</span>
            <input v-model="form.name" type="text" placeholder="例如 prod-01" />
          </label>
          <div class="grid grid-cols-[1fr_6rem] gap-3">
            <label class="ssh-manager-editor__field">
              <span>主机</span>
              <input v-model="form.host" type="text" placeholder="example.com 或 IP" />
            </label>
            <label class="ssh-manager-editor__field">
              <span>端口</span>
              <input v-model.number="form.port" type="number" min="1" max="65535" />
            </label>
          </div>
          <label class="ssh-manager-editor__field">
            <span>用户名</span>
            <input v-model="form.username" type="text" placeholder="root" />
          </label>
          <div class="ssh-manager-editor__auth flex gap-1.5">
            <button
              type="button"
              :class="{ 'is-on': form.authType === 'password' }"
              @click="form.authType = 'password'"
            >
              密码
            </button>
            <button
              type="button"
              :class="{ 'is-on': form.authType === 'key' }"
              @click="form.authType = 'key'"
            >
              私钥
            </button>
          </div>
          <label v-if="form.authType === 'password'" class="ssh-manager-editor__field">
            <span>密码{{ editingId ? '（留空沿用已存密码）' : '' }}</span>
            <input v-model="form.password" type="password" autocomplete="off" />
          </label>
          <template v-else>
            <label class="ssh-manager-editor__field">
              <span>私钥路径</span>
              <input v-model="form.keyPath" type="text" placeholder="~/.ssh/id_ed25519" />
            </label>
            <label class="ssh-manager-editor__field">
              <span>私钥口令{{ editingId ? '（留空沿用已存口令）' : '' }}</span>
              <input v-model="form.keyPassphrase" type="password" autocomplete="off" />
            </label>
          </template>

          <p
            v-if="testResult"
            class="ssh-manager-editor__test"
            :class="{ 'is-ok': testResult.startsWith('连接成功') }"
          >
            {{ testResult }}
          </p>

          <div class="flex items-center justify-between">
            <button
              type="button"
              class="ssh-manager-editor__btn"
              :disabled="testing || !formValid"
              @click="onTest"
            >
              {{ testing ? '测试中…' : '测试连接' }}
            </button>
            <div class="flex items-center gap-2">
              <button type="button" class="ssh-manager-editor__btn" @click="backToList">
                返回
              </button>
              <button
                type="button"
                class="ssh-manager-editor__save"
                :disabled="!formValid || saving"
                @click="onSave"
              >
                {{ saving ? '保存中…' : '保存' }}
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>
  </UiDialog>
</template>

<style scoped>
/* 区块: SSH 管理弹窗 · .ssh-manager */
.ssh-manager__empty,
.ssh-manager__error {
  padding: 24px 0;
  text-align: center;
  font-size: 12px;
  color: var(--ec-fg-muted);
}
.ssh-manager__error {
  color: var(--ec-danger, #e5484d);
}
.ssh-manager__lamp {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--ec-fg-muted);
  opacity: 0.5;
  flex-shrink: 0;
}
.ssh-manager__connect {
  border: 1px solid var(--ec-accent, #4c6ef5);
  border-radius: 7px;
  padding: 4px 12px;
  font-size: 12px;
  color: var(--ec-accent, #4c6ef5);
}
.ssh-manager__connect:hover {
  background: color-mix(in srgb, var(--ec-accent, #4c6ef5) 10%, transparent);
}
.ssh-manager__action {
  border: 1px solid var(--ec-border);
  border-radius: 7px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--ec-fg-muted);
}
.ssh-manager__action:hover {
  color: var(--ec-fg);
  background: var(--ec-canvas-inset);
}
.ssh-manager__action--danger:hover {
  color: var(--ec-danger, #e5484d);
}
.ssh-manager__add {
  border: 1px dashed var(--ec-border);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--ec-fg-muted);
}
.ssh-manager__add:hover {
  color: var(--ec-fg);
  background: var(--ec-canvas-inset);
}

/* 区块: SSH 编辑表单 · .ssh-manager-editor */
.ssh-manager-editor__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--ec-fg-muted);
}
.ssh-manager-editor__field input {
  border: 1px solid var(--ec-border);
  border-radius: 7px;
  padding: 6px 10px;
  font-size: 13px;
  color: var(--ec-fg);
  background: var(--ec-canvas);
  outline: none;
}
.ssh-manager-editor__field input:focus {
  border-color: var(--ec-accent, #4c6ef5);
}
.ssh-manager-editor__auth button {
  border: 1px solid var(--ec-border);
  border-radius: 7px;
  padding: 4px 14px;
  font-size: 12px;
  color: var(--ec-fg-muted);
}
.ssh-manager-editor__auth button.is-on {
  border-color: var(--ec-accent, #4c6ef5);
  color: var(--ec-accent, #4c6ef5);
  background: color-mix(in srgb, var(--ec-accent, #4c6ef5) 8%, transparent);
}
.ssh-manager-editor__test {
  font-size: 12px;
  color: var(--ec-danger, #e5484d);
}
.ssh-manager-editor__test.is-ok {
  color: #30a46c;
}
.ssh-manager-editor__btn,
.ssh-manager-editor__save {
  border: 1px solid var(--ec-border);
  border-radius: 7px;
  padding: 6px 14px;
  font-size: 12px;
  color: var(--ec-fg);
}
.ssh-manager-editor__btn:disabled {
  opacity: 0.45;
}
.ssh-manager-editor__save {
  border-color: var(--ec-accent, #4c6ef5);
  background: var(--ec-accent, #4c6ef5);
  color: #fff;
}
.ssh-manager-editor__save:disabled {
  opacity: 0.45;
}
</style>
