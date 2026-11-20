<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiField from '@/components/ui/UiField.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import { useMessage } from '@/components/ui/feedback'
import type { LibraryHttpConfig, LibrarySkill, LibrarySkillBody } from '@/api/library'
import HttpEndpointEditor from './HttpEndpointEditor.vue'
import { PROTOCOL_LABELS, httpUrlError } from './rules'

/**
 * 新建 / 编辑技能的基本信息。
 * 与 Web 控制台一致：新建只开放客户端(websocket)与 HTTP，服务端技能由导入产生；
 * 编辑已有服务端技能时正文不在这改（content 传空，后端沿用磁盘上的 SKILL.md）。
 */

const props = defineProps<{
  show: boolean
  initial: LibrarySkill | null
  takenNames: string[]
  busy: boolean
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  save: [body: LibrarySkillBody]
}>()

const message = useMessage()

const form = reactive({
  name: '',
  description: '',
  protocol: 'websocket' as string,
  folder: '',
  http: null as LibraryHttpConfig | null
})

/** 编辑已有技能时，即使协议不在新建允许列表里也要显示，否则没有选中项。 */
const protocolOptions = computed<string[]>(() => {
  const list = ['websocket', 'http']
  if (props.initial && !list.includes(props.initial.protocol)) list.unshift(props.initial.protocol)
  return list
})

watch(
  () => props.show,
  (show) => {
    if (!show) return
    const initial = props.initial
    form.name = initial?.name ?? ''
    form.description = initial?.description ?? ''
    form.protocol = initial?.protocol || 'websocket'
    form.folder = initial?.folder ?? ''
    form.http = initial?.http
      ? { url: initial.http.url, headers: initial.http.headers.map((item) => ({ ...item })) }
      : null
  },
  { immediate: true }
)

async function pickFolder(): Promise<void> {
  if (!window.api?.loop?.pickDirectory) {
    message.info('请直接填写本机技能目录的绝对路径')
    return
  }
  const picked = await window.api.loop.pickDirectory()
  if (picked) form.folder = picked
}

function submit(): void {
  const name = form.name.trim()
  if (!name) {
    message.warning('请填写技能名称')
    return
  }
  if (props.takenNames.includes(name)) {
    message.warning(`已有同名技能「${name}」`)
    return
  }
  if (form.protocol === 'websocket' && !form.folder.trim()) {
    message.warning('客户端技能需要填写目录')
    return
  }
  if (form.protocol === 'http') {
    const error = httpUrlError(form.http?.url ?? '')
    if (error) {
      message.warning(error)
      return
    }
  }
  emit('save', {
    name,
    description: form.description.trim(),
    protocol: form.protocol,
    folder: form.protocol === 'server' ? '' : form.folder.trim(),
    // 服务端技能的正文以磁盘上的 SKILL.md 为准，这里不传，让后端沿用文件。
    content: '',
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
    :title="initial ? `编辑技能 · ${initial.name}` : '新建技能'"
    width="560px"
    :mask-closable="false"
    :close-on-esc="!busy"
    @update:show="close"
  >
    <form class="flex flex-col gap-4" @submit.prevent="submit">
      <section class="flex flex-wrap items-center gap-2">
        <div class="min-w-[200px] flex-1">
          <UiField v-model="form.name" placeholder="技能名" />
        </div>
        <div class="flex shrink-0 overflow-hidden rounded-md border border-[var(--ec-border)]">
          <button
            v-for="(value, index) in protocolOptions"
            :key="value"
            type="button"
            class="px-2.5 py-1.5 text-xs"
            :class="[
              index > 0 ? 'border-l border-[var(--ec-border)]' : '',
              form.protocol === value
                ? 'bg-[color-mix(in_srgb,var(--ec-accent)_16%,transparent)] text-[var(--ec-accent)]'
                : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
            ]"
            @click="form.protocol = value"
          >
            {{ PROTOCOL_LABELS[value] || value }}
          </button>
        </div>
      </section>

      <section>
        <UiTextarea
          v-model="form.description"
          :rows="2"
          placeholder="这个技能做什么、什么时候触发"
        />
      </section>

      <section v-if="form.protocol === 'websocket'" class="flex flex-col gap-2">
        <label class="text-xs text-[var(--ec-fg-muted)]">
          本机技能目录（绝对路径，主文件为 SKILL.md）
        </label>
        <div class="flex items-center gap-2">
          <div class="min-w-0 flex-1">
            <UiField v-model="form.folder" placeholder="/Users/me/skills/my-skill" />
          </div>
          <UiButton size="small" class="shrink-0" @click="pickFolder">选择目录</UiButton>
        </div>
        <p class="text-xs text-[var(--ec-fg-muted)]">
          技能正文与脚本保存在这台电脑上，对话时由本机读取和执行，需要 Every Buddy 在线。
        </p>
      </section>

      <section v-else-if="form.protocol === 'server'">
        <p class="text-xs text-[var(--ec-fg-muted)]">
          服务端技能的正文与附件在详情页的文件面板里编辑。
        </p>
      </section>

      <section v-if="form.protocol === 'http'">
        <HttpEndpointEditor v-model="form.http" />
      </section>
    </form>
    <template #footer>
      <UiButton size="small" :disabled="busy" @click="close">取消</UiButton>
      <UiButton size="small" type="primary" :loading="busy" @click="submit">保存</UiButton>
    </template>
  </UiDialog>
</template>
