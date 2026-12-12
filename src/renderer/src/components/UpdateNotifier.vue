<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import DOMPurify from 'dompurify'
import UiButton from '@/components/ui/UiButton.vue'
import UiProgress from '@/components/ui/UiProgress.vue'
import { bindUpdateCheck } from '@/lib/updateCheck'
import type { UpdateStatus } from '@shared/updater'

const NOTES_TAGS = ['p', 'br', 'strong', 'em', 'b', 'i', 'a', 'ul', 'ol', 'li', 'code']

function looksLikeHtml(notes: string): boolean {
  return /<\/?[a-z][^>]*>/i.test(notes)
}

function sanitizeNotes(notes: string): string {
  const clean = DOMPurify.sanitize(notes, {
    ALLOWED_TAGS: NOTES_TAGS,
    ALLOWED_ATTR: ['href']
  })
  const root = document.createElement('div')
  root.innerHTML = clean
  for (const anchor of root.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') ?? ''
    if (!/^https?:\/\//i.test(href)) {
      anchor.replaceWith(document.createTextNode(anchor.textContent ?? ''))
      continue
    }
    anchor.setAttribute('target', '_blank')
    anchor.setAttribute('rel', 'noopener noreferrer')
  }
  return root.innerHTML
}

const bridgeReady = typeof window !== 'undefined' && Boolean(window.api?.updater)
const unpackaged = ref(false)
const pending = ref(false)
const installPending = ref(false)
/** 用户主动点了「检查更新」，此时下载进度才展示；后台静默下载不展示。 */
const manualCheckActive = ref(false)
const status = ref<UpdateStatus>({ state: 'idle' })

let stopStatus: (() => void) | undefined
let unbindCheck: (() => void) | undefined

const percent = computed(() => {
  if (status.value.state !== 'downloading') return 0
  const value = status.value.percent
  if (!Number.isFinite(value)) return 0
  return Math.round(Math.min(100, Math.max(0, value)))
})

const notesHtml = computed(() => {
  if (status.value.state !== 'available') return ''
  const notes = status.value.releaseNotes.trim()
  if (!notes || !looksLikeHtml(notes)) return ''
  const html = sanitizeNotes(notes)
  const text = html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim()
  return text ? html : ''
})

const notesPreview = computed(() => {
  if (status.value.state !== 'available') return ''
  const notes = status.value.releaseNotes.trim()
  if (!notes) return ''
  if (notes.length <= 280) return notes
  return `${notes.slice(0, 280)}…`
})

const dismissible = computed(
  () => status.value.state === 'not-available' || status.value.state === 'error'
)

const errorText = computed(() => (status.value.state === 'error' ? status.value.message : ''))

const panelTitle = computed(() => {
  const current = status.value
  switch (current.state) {
    case 'available':
      return `发现新版本 v${current.version}`
    case 'downloading':
      return `正在下载 ${percent.value}%`
    case 'downloaded':
      return `v${current.version} 已下载`
    case 'manual-install':
      return `v${current.version} 已下载，需要手动安装`
    case 'not-available':
      return unpackaged.value ? '开发模式不检查更新' : '当前已是最新版本'
    case 'error':
      return '更新失败'
    default:
      return ''
  }
})

const downloadedHint = computed(() => {
  if (status.value.state !== 'downloaded') return ''
  return status.value.macUnsigned
    ? '这个版本没有 Apple 开发者证书。点击「立即安装」后会打开安装文件夹，双击里面的「双击安装更新.command」，输入一次开机密码即可完成安装。'
    : '更新已准备好，点击「立即安装」重启并完成安装。'
})

const panelOpen = computed(() => {
  const state = status.value.state
  // 「静默下载」：下载过程和发现更新都不打扰用户，下载完成才提醒。
  // 用户手动点「检查更新」时，正在下载的进度才值得展示（pending 已在 finally 置回）。
  if (state === 'available') return false
  if (state === 'downloading') return manualCheckActive.value
  if (state === 'not-available' && pending.value) return false
  return (
    state === 'downloaded' ||
    state === 'manual-install' ||
    state === 'not-available' ||
    state === 'error'
  )
})

function dismiss(): void {
  if (!dismissible.value) return
  status.value = { state: 'idle' }
}

async function check(): Promise<void> {
  const updater = window.api?.updater
  if (!updater || pending.value || status.value.state === 'downloading') return
  pending.value = true
  status.value = { state: 'checking' }
  manualCheckActive.value = true
  try {
    const result = await updater.check()
    unpackaged.value = !result.packaged
    if (!result.packaged) {
      status.value = { state: 'not-available', version: result.version }
      manualCheckActive.value = false
    }
    // 打包版：有更新会在后台自动下载，进度和结果通过 onStatus 推送。
    // 没有更新时主进程会推送 not-available，在 onStatus 里复位 manualCheckActive。
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : '检查更新失败'
    status.value = { state: 'error', message }
    manualCheckActive.value = false
  } finally {
    pending.value = false
  }
}

async function install(): Promise<void> {
  const updater = window.api?.updater
  if (!updater || installPending.value) return
  installPending.value = true
  try {
    const result = await updater.install()
    if (result.kind === 'manual') {
      // 主进程已把 manual-install 状态推过来；这里再补一次，防止事件走丢。
      status.value = {
        state: 'manual-install',
        version: result.info.version,
        stagedApp: result.info.stagedApp,
        installer: result.info.installer,
        readme: result.info.readme,
        reason: result.reason
      }
      await updater.revealManual()
    }
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : '安装更新失败'
    status.value = { state: 'error', message }
  } finally {
    installPending.value = false
  }
}

async function revealManual(): Promise<void> {
  await window.api?.updater?.revealManual()
}

onMounted(() => {
  unbindCheck = bindUpdateCheck(check)
  const updater = window.api?.updater
  if (!updater) return
  stopStatus = updater.onStatus((next) => {
    status.value = next
    // 只在「用户主动检查」期间展示下载进度；一旦进入终态就复位，
    // 这样之后的后台静默下载不会突然弹出进度面板。
    if (
      next.state === 'not-available' ||
      next.state === 'downloaded' ||
      next.state === 'manual-install' ||
      next.state === 'error'
    ) {
      manualCheckActive.value = false
    }
  })
})

onUnmounted(() => {
  unbindCheck?.()
  unbindCheck = undefined
  stopStatus?.()
  stopStatus = undefined
})
</script>

<template>
  <div v-if="bridgeReady" class="updater-dock">
    <div v-if="panelOpen" class="updater-card">
      <div class="panel" role="status">
        <div class="panel-head">
          <p class="panel-title">{{ panelTitle }}</p>
          <UiButton v-if="dismissible" size="tiny" quaternary @click="dismiss">关闭</UiButton>
        </div>
        <!-- 发布说明来自 GitHub，已用 DOMPurify 去掉脚本和未知标签 -->
        <!-- eslint-disable vue/no-v-html -->
        <div
          v-if="status.state === 'available' && notesHtml"
          class="notes notes-html"
          v-html="notesHtml"
        />
        <!-- eslint-enable vue/no-v-html -->
        <p v-else-if="status.state === 'available'" class="notes">
          {{ notesPreview || '正在后台下载更新…' }}
        </p>
        <UiProgress v-if="status.state === 'downloading'" class="progress" :percentage="percent" />
        <p v-if="status.state === 'downloaded'" class="hint">{{ downloadedHint }}</p>
        <p v-if="status.state === 'manual-install'" class="notes">
          {{ status.reason }}
        </p>
        <p v-if="status.state === 'manual-install'" class="hint">
          新版本应用已解包到你的 Every Buddy
          数据目录。点击下方按钮打开文件夹，双击「双击安装更新.command」，输入一次开机密码即可完成安装。
        </p>
        <p v-if="status.state === 'error'" class="error">{{ errorText }}</p>
        <div
          v-if="status.state === 'downloaded' || status.state === 'manual-install'"
          class="actions"
        >
          <UiButton
            v-if="status.state === 'downloaded'"
            size="small"
            type="primary"
            :loading="installPending"
            :disabled="installPending"
            @click="install"
          >
            立即安装
          </UiButton>
          <UiButton v-else size="small" type="primary" @click="revealManual"
            >打开安装文件夹</UiButton
          >
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.updater-dock {
  position: fixed;
  left: 16px;
  bottom: 56px;
  z-index: 80;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  width: max-content;
  max-width: min(268px, calc(100vw - 32px));
  pointer-events: none;
}

.updater-dock > * {
  pointer-events: auto;
}

.updater-card {
  width: min(268px, calc(100vw - 32px));
}

.panel {
  padding: 12px;
  border-radius: 12px;
  background: var(--ec-canvas-subtle);
  color: var(--ec-fg, #e6edf3);
  border: 1px solid var(--ec-border);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
}

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.panel-title {
  margin: 0;
  font-size: var(--ec-text-body);
  font-weight: 600;
  line-height: 1.4;
  color: var(--ec-fg, #e6edf3);
}

.notes,
.hint,
.error {
  margin: 8px 0 0;
  font-size: var(--ec-text-meta);
  line-height: 1.5;
}

.notes {
  color: var(--ec-fg-muted, #8b949e);
  white-space: pre-wrap;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  user-select: text;
}

.notes-html {
  white-space: normal;
}

.notes-html :deep(p) {
  margin: 0;
}

.notes-html :deep(a) {
  color: var(--ec-accent, #3557f5);
  overflow-wrap: anywhere;
}

.notes-html :deep(ul),
.notes-html :deep(ol) {
  margin: 4px 0 0;
  padding-left: 1.1em;
}

.hint {
  color: var(--ec-fg-muted, #8b949e);
}

.error {
  color: var(--ec-danger, #f85149);
  word-break: break-word;
}

.progress {
  margin-top: 10px;
}

.actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}
</style>
