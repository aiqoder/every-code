<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiField from '@/components/ui/UiField.vue'
import EditIcon from '@/components/icons/EditIcon.vue'
import TrashIcon from '@/components/icons/TrashIcon.vue'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import {
  DEFAULT_QUICK_SEND_CATEGORY_ID,
  QUICK_SEND_CATEGORY_NAME_MAX,
  type QuickSendCategory
} from '../quickSend'

const props = defineProps<{
  show: boolean
  categories: QuickSendCategory[]
  /** categoryId -> 该分类下的话术条数 */
  counts: Record<string, number>
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  create: [name: string]
  rename: [id: string, name: string]
  remove: [id: string]
}>()

const newName = ref('')
const newError = ref('')
const renamingId = ref('')
const renameDraft = ref('')
const renameError = ref('')
const confirmId = ref('')
/** 重命名输入框是 v-for 里的元素，模板 ref 会被收成数组，这里用函数 ref 只留当前那一个。 */
let renameInputEl: HTMLInputElement | null = null

function bindRenameInput(el: unknown): void {
  renameInputEl = el instanceof HTMLInputElement ? el : null
}

const totalText = computed(() => {
  const total = Object.values(props.counts).reduce((sum, count) => sum + count, 0)
  return `${props.categories.length} 个分类 · ${total} 条话术`
})

watch(
  () => props.show,
  (show) => {
    if (!show) return
    newName.value = ''
    newError.value = ''
    renamingId.value = ''
    renameDraft.value = ''
    renameError.value = ''
    confirmId.value = ''
  }
)

function nameTaken(name: string, exceptId = ''): boolean {
  return props.categories.some((category) => category.id !== exceptId && category.name === name)
}

function createCategory(): void {
  const name = newName.value.trim().slice(0, QUICK_SEND_CATEGORY_NAME_MAX)
  if (!name) {
    newError.value = '请输入分类名称'
    return
  }
  if (nameTaken(name)) {
    newError.value = '已有同名分类'
    return
  }
  emit('create', name)
  newName.value = ''
  newError.value = ''
}

function startRename(id: string): void {
  const category = props.categories.find((item) => item.id === id)
  if (!category) return
  confirmId.value = ''
  renamingId.value = id
  renameDraft.value = category.name
  renameError.value = ''
  void nextTick(() => {
    renameInputEl?.focus()
    renameInputEl?.select()
  })
}

function cancelRename(): void {
  renamingId.value = ''
  renameDraft.value = ''
  renameError.value = ''
}

function saveRename(): void {
  const id = renamingId.value
  if (!id) return
  const name = renameDraft.value.trim().slice(0, QUICK_SEND_CATEGORY_NAME_MAX)
  if (!name) {
    renameError.value = '分类名不能为空'
    return
  }
  if (nameTaken(name, id)) {
    renameError.value = '已有同名分类'
    return
  }
  emit('rename', id, name)
  cancelRename()
}

function askRemove(id: string): void {
  if (id === DEFAULT_QUICK_SEND_CATEGORY_ID) return
  renamingId.value = ''
  confirmId.value = id
}

function removeCategory(): void {
  if (!confirmId.value) return
  emit('remove', confirmId.value)
  confirmId.value = ''
}
</script>

<template>
  <UiDialog :show="show" title="管理分类" width="470px" @update:show="emit('update:show', $event)">
    <p class="cat-total">{{ totalText }}</p>

    <div class="cat-list">
      <div v-for="category in categories" :key="category.id" class="cat-row">
        <template v-if="renamingId === category.id">
          <div class="cat-rename">
            <input
              :ref="bindRenameInput"
              v-model="renameDraft"
              class="cat-input"
              type="text"
              :maxlength="QUICK_SEND_CATEGORY_NAME_MAX"
              @keydown.enter.prevent="saveRename"
              @keydown.esc.stop.prevent="cancelRename"
            />
            <UiButton size="small" @click="saveRename">保存</UiButton>
            <UiButton size="small" quaternary @click="cancelRename">取消</UiButton>
          </div>
        </template>

        <template v-else-if="confirmId === category.id">
          <div class="cat-confirm">
            <span> 删除「{{ category.name }}」及其 {{ counts[category.id] || 0 }} 条话术？ </span>
            <UiButton size="small" quaternary @click="confirmId = ''">取消</UiButton>
            <button type="button" class="cat-del" @click="removeCategory">删除</button>
          </div>
        </template>

        <template v-else>
          <div class="cat-name">
            <span class="cat-label">{{ category.name }}</span>
            <span v-if="category.id === DEFAULT_QUICK_SEND_CATEGORY_ID" class="cat-badge"
              >默认</span
            >
          </div>
          <span class="cat-count">{{ counts[category.id] || 0 }} 条</span>
          <div v-if="category.id !== DEFAULT_QUICK_SEND_CATEGORY_ID" class="cat-ops">
            <button type="button" title="重命名" @click="startRename(category.id)">
              <EditIcon />
            </button>
            <button type="button" class="danger" title="删除分类" @click="askRemove(category.id)">
              <TrashIcon />
            </button>
          </div>
        </template>
      </div>

      <p v-if="renameError" class="cat-error">{{ renameError }}</p>
    </div>

    <div class="cat-new">
      <UiField
        v-model="newName"
        :maxlength="QUICK_SEND_CATEGORY_NAME_MAX"
        :placeholder="`新分类名称，最多 ${QUICK_SEND_CATEGORY_NAME_MAX} 字`"
        @keydown.enter.prevent="createCategory"
      />
      <UiButton type="primary" @click="createCategory">
        <PlusIcon class="cat-plus" />
        新建分类
      </UiButton>
    </div>
    <p v-if="newError" class="cat-error">{{ newError }}</p>
    <p class="cat-tip">
      「默认分类」是新建快捷语的默认归属，不能删除或重命名；删除分类时，其中的话术会一并删除。
    </p>

    <template #footer>
      <UiButton @click="emit('update:show', false)">完成</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.cat-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  box-sizing: border-box;
  border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent);
  border-radius: 7px;
  background: var(--ec-canvas-inset);
  padding: 0 8px;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-meta);
  outline: none;
}

.cat-input:focus {
  border-color: var(--accent);
}

.cat-del {
  flex-shrink: 0;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: var(--error);
  color: #fff;
  font-size: var(--ec-text-meta);
  cursor: pointer;
}

.cat-del:hover {
  filter: brightness(1.08);
}

.cat-total {
  margin: 0 0 8px;
  color: var(--text-muted);
  font-size: var(--ec-text-meta);
}

.cat-list {
  max-height: 260px;
  overflow: auto;
  margin: 0 -4px;
}

.cat-list::-webkit-scrollbar {
  width: 6px;
}

.cat-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 6px;
  border-radius: var(--radius-sm);
}

.cat-row:hover {
  background: var(--surface-hover);
}

.cat-name {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cat-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cat-badge {
  flex-shrink: 0;
  padding: 0 6px;
  border: 1px solid color-mix(in srgb, var(--accent) 34%, transparent);
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 10px;
  line-height: 16px;
}

.cat-count {
  flex-shrink: 0;
  color: var(--text-muted);
  font-size: var(--ec-text-meta);
  font-variant-numeric: tabular-nums;
}

.cat-ops {
  display: flex;
  flex-shrink: 0;
  gap: 2px;
  opacity: 0.72;
}

.cat-row:hover .cat-ops,
.cat-ops:focus-within {
  opacity: 1;
}

.cat-ops button {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.cat-ops button:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.cat-ops button.danger:hover {
  background: color-mix(in srgb, var(--error) 14%, transparent);
  color: var(--error);
}

.cat-ops svg {
  width: 14px;
  height: 14px;
}

.cat-rename,
.cat-confirm {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.cat-confirm {
  padding: 2px 0;
}

.cat-confirm span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--ec-text-meta);
}

.cat-error {
  margin: 4px 6px 0;
  color: var(--error);
  font-size: var(--ec-text-meta);
}

.cat-new {
  display: flex;
  gap: 6px;
  margin-top: 10px;
  padding-top: 12px;
  border-top: 1px dashed var(--border);
}

.cat-plus {
  width: 13px;
  height: 13px;
}

.cat-tip {
  margin: 10px 0 0;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
  line-height: 1.6;
}
</style>
