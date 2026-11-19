<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useMessage } from '@/components/ui/feedback'
import { useThemeStore } from '@/stores/themeStore'
import type { LoopPackage } from '@shared/loop'

/**
 * 应用配置界面：加载插件包内的 ui/index.html，字段和校验都由插件自己决定。
 * 宿主只做三件事：给沙箱 iframe 一个地址、转发 window.ecpkg 的调用、把值存到本机。
 */

const props = defineProps<{
  show: boolean
  pkg: LoopPackage | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  changed: [pkg: LoopPackage]
}>()

const message = useMessage()
const theme = useThemeStore()
const frame = ref<HTMLIFrameElement | null>(null)
const loading = ref(true)
const errorText = ref('')
const busy = ref(false)
const reloadKey = ref(0)

const title = computed(() => (props.pkg ? `配置「${props.pkg.name}」` : '配置'))
const canUseHost = computed(() => !!window.api?.loop?.getPackageEnv)
const src = computed(() => {
  const pkg = props.pkg
  if (!pkg) return ''
  const name = theme.isDark ? 'dark' : 'light'
  return `ecpkg://ui/${encodeURIComponent(pkg.id)}/index.html?ecTheme=${name}`
})

watch(
  () => (props.show ? (props.pkg?.id ?? '') : ''),
  (id) => {
    loading.value = true
    errorText.value = ''
    if (!id) return
    if (!canUseHost.value) {
      errorText.value = '配置界面只能在桌面端打开'
      loading.value = false
      return
    }
    reloadKey.value += 1
  }
)

watch(
  () => theme.isDark,
  (dark) => postTheme(dark ? 'dark' : 'light')
)

onMounted(() => window.addEventListener('message', onMessage))
onBeforeUnmount(() => window.removeEventListener('message', onMessage))

function onMessage(event: MessageEvent): void {
  const win = frame.value?.contentWindow
  if (!win || event.source !== win) return
  const data = event.data as Record<string, unknown> | null
  if (!data || typeof data !== 'object' || data.source !== 'ecpkg') return
  void handle(data)
}

async function handle(data: Record<string, unknown>): Promise<void> {
  const pkg = props.pkg
  if (!pkg) return
  const type = String(data.type || '')
  if (type === 'notify') {
    message.info(String(data.text ?? ''))
    return
  }
  if (type === 'close') {
    requestClose()
    return
  }
  try {
    const result = await invoke(pkg, String(data.method || ''), data.params)
    reply({ id: data.id, ok: true, data: result ?? null })
  } catch (err) {
    reply({ id: data.id, ok: false, error: err instanceof Error ? err.message : '调用失败' })
  }
}

async function invoke(pkg: LoopPackage, method: string, params: unknown): Promise<unknown> {
  const loop = window.api?.loop
  if (!loop) throw new Error('配置界面只能在桌面端使用')
  if (method === 'info') {
    return { id: pkg.id, name: pkg.name, version: pkg.version, theme: themeName() }
  }
  if (method === 'env:get') return loop.getPackageEnv(pkg.id)
  if (method === 'env:set') {
    const values = (params as { values?: Record<string, string> } | undefined)?.values ?? {}
    return emitSaved(await loop.savePackageEnv(pkg.id, values))
  }
  if (method === 'env:clear') return emitSaved(await loop.clearPackageEnv(pkg.id))
  throw new Error(`不支持的调用: ${method}`)
}

function emitSaved(updated: LoopPackage): null {
  if (updated) emit('changed', updated)
  return null
}

function reply(payload: Record<string, unknown>): void {
  frame.value?.contentWindow?.postMessage({ source: 'ecpkg-host', ...payload }, '*')
}

/** 通知插件界面执行保存：由插件自己收集字段、校验后调 ecpkg.setEnv。 */
function requestSave(): void {
  const win = frame.value?.contentWindow
  if (!win) {
    message.info('插件界面还没准备好')
    return
  }
  win.postMessage({ source: 'ecpkg-host', type: 'save' }, '*')
}

function postTheme(name: 'light' | 'dark'): void {
  frame.value?.contentWindow?.postMessage({ source: 'ecpkg-host', type: 'theme', theme: name }, '*')
}

function themeName(): 'light' | 'dark' {
  return theme.isDark ? 'dark' : 'light'
}

function onLoad(): void {
  loading.value = false
  postTheme(themeName())
}

function onError(): void {
  loading.value = false
  errorText.value = '没有读到插件界面，请确认包内提供了 ui/index.html'
}

function requestClose(): void {
  if (busy.value) return
  emit('update:show', false)
}

function onShow(value: boolean): void {
  if (!value) requestClose()
  else emit('update:show', true)
}

async function clearEnv(): Promise<void> {
  const pkg = props.pkg
  const loop = window.api?.loop
  if (!pkg || !loop || busy.value) return
  if (!window.confirm('清空这个插件已保存在本机的配置？')) return
  busy.value = true
  try {
    emitSaved(await loop.clearPackageEnv(pkg.id))
    message.success('已清空本机配置')
    reloadKey.value += 1
  } catch (err) {
    message.error(err instanceof Error ? err.message : '清空失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="title"
    width="760px"
    :mask-closable="false"
    :close-on-esc="!busy"
    @update:show="onShow"
  >
    <div class="wrap">
      <iframe
        v-if="src && !errorText"
        :key="reloadKey"
        ref="frame"
        :src="src"
        class="frame"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
        referrerpolicy="no-referrer"
        @load="onLoad"
        @error="onError"
      />
      <p v-if="loading && !errorText" class="note">正在加载插件界面…</p>
      <p v-if="errorText" class="warn">{{ errorText }}</p>
    </div>
    <template #footer>
      <p class="foot-note">界面与配置项由插件自己提供</p>
      <UiButton v-if="pkg?.configured" size="small" :disabled="busy" @click="clearEnv">
        清空本机配置
      </UiButton>
      <UiButton size="small" type="primary" :disabled="busy || !frame" @click="requestSave">
        保存
      </UiButton>
      <UiButton size="small" @click="requestClose">关闭</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.wrap {
  position: relative;
  min-height: 320px;
}

.frame {
  display: block;
  width: 100%;
  height: min(62vh, 560px);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}

.note {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
  color: var(--ec-fg-muted);
  font-size: 13px;
  pointer-events: none;
}

.warn {
  margin: 0;
  padding: 24px 0;
  color: var(--ec-danger);
  font-size: 13px;
  text-align: center;
}

.foot-note {
  margin: 0 auto 0 0;
  color: var(--ec-fg-muted);
  font-size: 12px;
}
</style>
