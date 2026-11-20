<script setup lang="ts">
import { reactive, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import { useMessage } from '@/components/ui/feedback'
import type { LibraryHttpConfig, LibraryParam, LibraryTool, LibraryToolBody } from '@/api/library'
import HttpEndpointEditor from './HttpEndpointEditor.vue'
import ParamsEditor from './ParamsEditor.vue'
import { RESERVED_TOOL_NAMES, cloneParams, httpUrlError, paramsError } from './rules'

/** 新建 / 编辑自建工具。预定义与插件包条目不进入这里。 */

const props = defineProps<{
  show: boolean
  initial: LibraryTool | null
  /** 已占用的工具名（不含当前编辑条目），小写。 */
  takenNames: string[]
  busy: boolean
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  save: [body: LibraryToolBody]
}>()

const message = useMessage()

const form = reactive({
  name: '',
  description: '',
  protocol: 'websocket' as 'http' | 'websocket',
  http: null as LibraryHttpConfig | null,
  parameters: [] as LibraryParam[]
})

watch(
  () => props.show,
  (show) => {
    if (!show) return
    const initial = props.initial
    form.name = initial?.name ?? ''
    form.description = initial?.description ?? ''
    form.protocol = initial?.protocol === 'http' ? 'http' : 'websocket'
    form.http = initial?.http
      ? { url: initial.http.url, headers: initial.http.headers.map((item) => ({ ...item })) }
      : null
    form.parameters = cloneParams(initial?.parameters ?? [])
  },
  { immediate: true }
)

function submit(): void {
  const name = form.name.trim()
  if (!name) {
    message.warning('请填写工具名称')
    return
  }
  if (RESERVED_TOOL_NAMES.has(name.toLowerCase())) {
    message.warning(`「${name}」是系统保留名`)
    return
  }
  if (props.takenNames.includes(name.toLowerCase())) {
    message.warning(`已有同名工具「${name}」`)
    return
  }
  if (form.protocol === 'http') {
    const error = httpUrlError(form.http?.url ?? '')
    if (error) {
      message.warning(error)
      return
    }
  }
  const paramError = paramsError(form.parameters)
  if (paramError) {
    message.warning(paramError)
    return
  }
  emit('save', {
    name,
    description: form.description.trim(),
    protocol: form.protocol,
    parameters: form.parameters,
    http: form.protocol === 'http' ? (form.http ?? { url: '', headers: [] }) : undefined
  })
}

function close(): void {
  if (props.busy) return
  emit('update:show', false)
}
</script>

<template>
  <UiDialog
    :show="show"
    :title="initial ? `编辑工具 · ${initial.name}` : '新建工具'"
    width="640px"
    :mask-closable="false"
    :close-on-esc="!busy"
    @update:show="close"
  >
    <form class="flex flex-col gap-4" @submit.prevent="submit">
      <section class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <div class="min-w-[220px] flex-1">
            <UiField v-model="form.name" placeholder="工具名，例如 query_order" />
          </div>
          <div class="flex shrink-0 overflow-hidden rounded-md border border-[var(--ec-border)]">
            <button
              type="button"
              class="px-2.5 py-1.5 text-xs"
              :class="
                form.protocol === 'websocket'
                  ? 'bg-[color-mix(in_srgb,var(--ec-accent)_16%,transparent)] text-[var(--ec-accent)]'
                  : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
              "
              @click="form.protocol = 'websocket'"
            >
              客户端执行
            </button>
            <button
              type="button"
              class="border-l border-[var(--ec-border)] px-2.5 py-1.5 text-xs"
              :class="
                form.protocol === 'http'
                  ? 'bg-[color-mix(in_srgb,var(--ec-accent)_16%,transparent)] text-[var(--ec-accent)]'
                  : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
              "
              @click="form.protocol = 'http'"
            >
              HTTP 调用
            </button>
          </div>
        </div>
        <p class="text-xs text-[var(--ec-fg-muted)]">
          {{
            form.protocol === 'websocket'
              ? '服务端只保存名称和参数，由在线客户端的同名工具本地执行（内置工具或 ~/.every-buddy/tools/ 里的 .js）。'
              : '由服务端 POST 到下面的 URL。'
          }}
        </p>
      </section>

      <section>
        <UiTextarea
          v-model="form.description"
          :rows="2"
          placeholder="给模型看的说明：做什么、何时调用"
        />
      </section>

      <section v-if="form.protocol === 'http'">
        <HttpEndpointEditor v-model="form.http" />
      </section>

      <section class="flex flex-col gap-2">
        <label class="text-xs font-medium text-[var(--ec-fg-muted)]">参数</label>
        <ParamsEditor v-model="form.parameters" />
      </section>
    </form>
    <template #footer>
      <UiButton size="small" :disabled="busy" @click="close">取消</UiButton>
      <UiButton size="small" type="primary" :loading="busy" @click="submit">保存</UiButton>
    </template>
  </UiDialog>
</template>
