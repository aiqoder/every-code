<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useMessage } from '@/components/ui/feedback'
import { listPredefinedTools, type PredefinedTool } from '@/api/packages'
import type { LoopPackage } from '@shared/loop'

/**
 * 选装服务端预定义工具。
 *
 * 这些工具的名称与参数由服务端定义，客户端只负责执行；这里勾选的结果写进本机
 * 安装记录（覆盖 manifest 的 predefinedTools），随后通过 /packages/sync 变成
 * 服务端上的普通绑定关系 —— 不复制工具条目，卸载插件时绑定一并清理。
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
const loading = ref(false)
const busy = ref(false)
const errorText = ref('')
const catalog = ref<PredefinedTool[]>([])
const picked = ref<Set<string>>(new Set())
/** 是否接管选装：关掉就交回服务端默认名单（同步时不带 predefinedTools 字段）。 */
const custom = ref(false)

const title = computed(() => (props.pkg ? `选装服务端工具 · ${props.pkg.name}` : '选装服务端工具'))

/** 只有客户端执行的工具才需要选装；Task/AskQuestion 这类服务端框架工具始终可用。 */
const clientTools = computed(() => catalog.value.filter((tool) => tool.executor === 'client'))

const ownToolNames = computed(
  () => new Set((props.pkg?.tools ?? []).map((t) => t.name.toLowerCase()))
)

watch(
  () => (props.show ? (props.pkg?.id ?? '') : ''),
  (id) => {
    errorText.value = ''
    if (!id) return
    void load()
  }
)

async function load(): Promise<void> {
  const pkg = props.pkg
  if (!pkg) return
  loading.value = true
  try {
    catalog.value = await listPredefinedTools()
    const declared = pkg.predefinedTools
    custom.value = declared !== undefined
    const names = declared ?? catalog.value.filter((t) => t.defaultSelected).map((t) => t.name)
    picked.value = new Set(names.map((name) => name.toLowerCase()))
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '读取服务端工具清单失败'
  } finally {
    loading.value = false
  }
}

function toggle(tool: PredefinedTool): void {
  const key = tool.name.toLowerCase()
  const next = new Set(picked.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  picked.value = next
}

function isChecked(tool: PredefinedTool): boolean {
  return picked.value.has(tool.name.toLowerCase())
}

/** 包自带同名工具时以包内实现为准，选装它没有意义。 */
function shadowed(tool: PredefinedTool): boolean {
  return ownToolNames.value.has(tool.name.toLowerCase())
}

function selectedNames(): string[] {
  return clientTools.value.filter((tool) => isChecked(tool)).map((tool) => tool.name)
}

async function save(): Promise<void> {
  const pkg = props.pkg
  const api = window.api?.loop
  if (!pkg || !api?.setPackagePredefinedTools) {
    errorText.value = '选装只能在桌面端保存'
    return
  }
  busy.value = true
  errorText.value = ''
  try {
    // custom 关掉时传 undefined：恢复「按 manifest / 服务端默认名单」。
    const updated = await api.setPackagePredefinedTools(
      pkg.id,
      custom.value ? selectedNames() : undefined
    )
    emit('changed', updated)
    message.success('已保存选装')
    emit('update:show', false)
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    busy.value = false
  }
}

function close(): void {
  if (busy.value) return
  emit('update:show', false)
}
</script>

<template>
  <UiDialog :show="show" :title="title" width="560px" :close-on-esc="!busy" @update:show="close">
    <div class="wrap">
      <label class="switch-row">
        <input v-model="custom" type="checkbox" />
        <span>
          自己决定装哪些
          <em>不勾选则用服务端默认名单（读文件、改文件、搜索、执行命令等）</em>
        </span>
      </label>

      <p v-if="loading" class="note">正在读取服务端工具清单…</p>
      <p v-else-if="errorText" class="warn">{{ errorText }}</p>
      <template v-else>
        <p class="hint">
          这些工具由服务端定义、在本机执行，需要 Every Buddy 在线才能真正跑起来。 Task / AskQuestion
          这类服务端框架工具始终可用，不在选装范围内。
        </p>
        <ul class="list" :class="{ dim: !custom }">
          <li v-for="tool in clientTools" :key="tool.name">
            <label>
              <input
                type="checkbox"
                :checked="isChecked(tool)"
                :disabled="!custom || busy || tool.disabled || shadowed(tool)"
                @change="toggle(tool)"
              />
              <span class="text">
                <strong>{{ tool.displayName || tool.name }}</strong>
                <code>{{ tool.name }}</code>
                <em>{{ tool.description || '无说明' }}</em>
                <em v-if="tool.disabled" class="tag">已在控制台关闭</em>
                <em v-else-if="shadowed(tool)" class="tag">插件自带同名工具，以插件为准</em>
              </span>
            </label>
          </li>
        </ul>
        <p v-if="clientTools.length === 0" class="note">服务端还没有可选装的客户端工具</p>
      </template>
    </div>
    <template #footer>
      <p class="foot-note">保存后自动同步到服务端；未登录时只存本机</p>
      <UiButton size="small" type="primary" :disabled="busy || loading" @click="save">
        保存
      </UiButton>
      <UiButton size="small" :disabled="busy" @click="close">关闭</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.wrap {
  min-height: 220px;
}

.switch-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 13px;
}

.switch-row em {
  display: block;
  margin-top: 2px;
  color: var(--ec-fg-muted);
  font-size: 12px;
  font-style: normal;
}

.hint {
  margin: 12px 0 8px;
  color: var(--ec-fg-muted);
  font-size: 12px;
  line-height: 1.6;
}

.list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: min(46vh, 380px);
  overflow: auto;
}

.list.dim {
  opacity: 0.55;
}

.list li {
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}

.list li:last-child {
  border-bottom: none;
}

.list label {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.text {
  min-width: 0;
  font-size: 13px;
}

.text code {
  margin-left: 6px;
  color: var(--ec-fg-muted);
  font-size: 12px;
}

.text em {
  display: block;
  margin-top: 2px;
  color: var(--ec-fg-muted);
  font-size: 12px;
  font-style: normal;
}

.text em.tag {
  color: var(--ec-attention);
}

.note {
  margin: 0;
  padding: 24px 0;
  color: var(--ec-fg-muted);
  font-size: 13px;
  text-align: center;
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
