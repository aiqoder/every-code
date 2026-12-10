<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { InstalledAgentPackage } from '@shared/local'
import { useMessage } from '@/components/ui/feedback'
import { useThemeStore } from '@/stores/themeStore'

/**
 * 安装包自带配置界面（ui/index.html）。
 *
 * 沿用旧插件包的 window.ecpkg 协议：iframe 只能通过 postMessage 和宿主说话，
 * 读写的是这个包自己的 agent-config/<id>.json。字段和校验都由包自己决定，
 * 宿主只提供地址、转发调用、提供「保存/清空」两个动作。
 */

const props = withDefaults(
  defineProps<{ pkg: InstalledAgentPackage | null; fill?: boolean }>(),
  { fill: false }
)
const emit = defineEmits<{ changed: [values: Record<string, string>]; close: [] }>()

const message = useMessage()
const theme = useThemeStore()
const frame = ref<HTMLIFrameElement | null>(null)
const loading = ref(true)
const errorText = ref('')
const busy = ref(false)
const reloadKey = ref(0)
const configured = ref(false)

const src = computed(() => {
  const pkg = props.pkg
  if (!pkg || !pkg.hasUi) return ''
  const name = theme.isDark ? 'dark' : 'light'
  return `ecpkg://ui/${encodeURIComponent(pkg.id)}/index.html?ecTheme=${name}`
})

onMounted(() => {
  window.addEventListener('message', onMessage)
  void refreshConfigured()
})

onBeforeUnmount(() => window.removeEventListener('message', onMessage))

watch(
  () => props.pkg?.id,
  () => {
    loading.value = true
    errorText.value = ''
    reloadKey.value += 1
    void refreshConfigured()
  }
)

watch(
  () => theme.isDark,
  (dark) => postTheme(dark ? 'dark' : 'light')
)

async function refreshConfigured(): Promise<void> {
  const pkg = props.pkg
  if (!pkg) return
  try {
    const values = await window.api.local.packageEnv(pkg.id)
    configured.value = Object.keys(values).length > 0
  } catch {
    configured.value = false
  }
}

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
    emit('close')
    return
  }
  try {
    const result = await invoke(pkg, String(data.method || ''), data.params)
    reply({ id: data.id, ok: true, data: result ?? null })
  } catch (err) {
    reply({ id: data.id, ok: false, error: err instanceof Error ? err.message : '调用失败' })
  }
}

async function invoke(
  pkg: InstalledAgentPackage,
  method: string,
  params: unknown
): Promise<unknown> {
  if (method === 'info') {
    return { id: pkg.id, name: pkg.name, version: pkg.version, theme: themeName() }
  }
  if (method === 'env:get') return window.api.local.packageEnv(pkg.id)
  if (method === 'env:set') {
    const values = (params as { values?: Record<string, string> } | undefined)?.values ?? {}
    const saved = await window.api.local.savePackageEnv(pkg.id, values)
    configured.value = Object.keys(saved).length > 0
    emit('changed', saved)
    return null
  }
  if (method === 'env:clear') {
    await window.api.local.clearPackageEnv(pkg.id)
    configured.value = false
    emit('changed', {})
    return null
  }
  throw new Error(`不支持的调用: ${method}`)
}

function reply(payload: Record<string, unknown>): void {
  frame.value?.contentWindow?.postMessage({ source: 'ecpkg-host', ...payload }, '*')
}

/** 通知包界面执行保存：包自己收集字段、校验后调 ecpkg.setEnv。 */
function requestSave(): void {
  const win = frame.value?.contentWindow
  if (!win) {
    message.info('配置界面还没准备好')
    return
  }
  win.postMessage({ source: 'ecpkg-host', type: 'save' }, '*')
}

async function clearEnv(): Promise<void> {
  const pkg = props.pkg
  if (!pkg || busy.value) return
  busy.value = true
  try {
    await window.api.local.clearPackageEnv(pkg.id)
    configured.value = false
    emit('changed', {})
    message.success('已清空本机配置')
    reloadKey.value += 1
  } catch (err) {
    message.error(err instanceof Error ? err.message : '清空失败')
  } finally {
    busy.value = false
  }
}

function postTheme(name: 'light' | 'dark'): void {
  frame.value?.contentWindow?.postMessage({ source: 'ecpkg-host', type: 'theme', theme: name }, '*')
}

function themeName(): 'light' | 'dark' {
  return theme.isDark ? 'dark' : 'light'
}

function onLoad(): void {
  loading.value = false
  postTheme(theme.isDark ? 'dark' : 'light')
}

function onError(): void {
  loading.value = false
  errorText.value = '没有读到配置界面，请确认包内提供了 ui/index.html'
}
</script>

<template>
  <div class="flex min-h-0 flex-col" :class="{ 'h-full': fill }">
    <div class="relative" :class="fill ? 'min-h-0 flex-1' : ''">
      <iframe
        v-if="src && !errorText"
        :key="reloadKey"
        ref="frame"
        :src="src"
        class="block w-full rounded-lg border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)]"
        :class="fill ? 'h-full' : 'h-[420px]'"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
        referrerpolicy="no-referrer"
        @load="onLoad"
        @error="onError"
      />
      <p
        v-if="loading && !errorText"
        class="pointer-events-none absolute inset-0 grid place-items-center text-xs text-[var(--ec-fg-muted)]"
      >
        正在加载配置界面…
      </p>
      <p v-if="errorText" class="rounded-lg border border-[var(--ec-border)] py-8 text-center text-xs text-[var(--ec-danger)]">
        {{ errorText }}
      </p>
    </div>

    <div class="mt-2 flex items-center gap-2">
      <span class="flex-1" />
      <button
        v-if="configured"
        type="button"
        class="h-7 rounded-md border border-[var(--ec-field-border)] px-2.5 text-xs hover:bg-[color-mix(in_srgb,var(--ec-fg)_8%,transparent)] disabled:opacity-40"
        :disabled="busy"
        @click="clearEnv"
      >
        清空本机配置
      </button>
      <button
        type="button"
        class="h-7 rounded-md bg-[var(--ec-accent)] px-3 text-xs text-[var(--ec-on-accent)] hover:brightness-110 disabled:opacity-50"
        :disabled="busy || !frame"
        @click="requestSave"
      >
        保存
      </button>
    </div>
  </div>
</template>
