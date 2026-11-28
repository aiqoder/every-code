<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from '@/components/ui/feedback'
import QuickSendItemDialog from './QuickSendItemDialog.vue'
import QuickSendCategoryDialog from './QuickSendCategoryDialog.vue'
import PlusIcon from './icons/PlusIcon.vue'
import EditIcon from './icons/EditIcon.vue'
import TrashIcon from './icons/TrashIcon.vue'
import {
  DEFAULT_QUICK_SEND_CATEGORY_ID,
  createQuickSendId,
  loadQuickSend,
  saveQuickSend,
  type QuickSendCategory,
  type QuickSendItem
} from '../quickSend'

const emit = defineEmits<{
  close: []
  /** 点了某条话术：由上层直接当消息发出去 */
  pick: [text: string]
}>()

const message = useMessage()
const initial = loadQuickSend()

const categories = ref<QuickSendCategory[]>(initial.categories)
const items = ref<QuickSendItem[]>(initial.items)
const activeCategoryId = ref(initial.categories[0]?.id || DEFAULT_QUICK_SEND_CATEGORY_ID)
const query = ref('')
const searchRef = ref<HTMLInputElement | null>(null)
const confirmItemId = ref('')

const editingItem = ref<QuickSendItem | null>(null)
const itemDialogShow = ref(false)
const categoryDialogShow = ref(false)

const activeCategory = computed(
  () =>
    categories.value.find((category) => category.id === activeCategoryId.value) ||
    categories.value[0] ||
    null
)

const searching = computed(() => query.value.trim().length > 0)

const totalCount = computed(() => items.value.length)

const counts = computed<Record<string, number>>(() => {
  const result: Record<string, number> = {}
  for (const category of categories.value) result[category.id] = 0
  for (const item of items.value) {
    result[item.categoryId] = (result[item.categoryId] || 0) + 1
  }
  return result
})

/** 搜索时跨分类，否则只看当前分类；顺序保持存储顺序（新建的在最前）。 */
const visibleItems = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (keyword) {
    return items.value.filter((item) => item.text.toLowerCase().includes(keyword))
  }
  return items.value.filter((item) => item.categoryId === activeCategoryId.value)
})

const emptyCopy = computed(() => {
  if (searching.value) {
    return { title: '没有匹配的快捷语', hint: '换个关键词，或直接新建一条', action: '新建快捷语' }
  }
  return {
    title: `「${activeCategory.value?.name || '默认分类'}」还没有快捷语`,
    hint: '把常说的话存下来，下次一键填进输入框',
    action: '在该分类下新建'
  }
})

function categoryName(id: string): string {
  return categories.value.find((category) => category.id === id)?.name || '默认分类'
}

function persist(): void {
  if (!saveQuickSend({ version: 1, categories: categories.value, items: items.value })) {
    message.error('本地保存失败，这次改动只在当前窗口生效')
  }
}

function selectCategory(id: string): void {
  activeCategoryId.value = id
  query.value = ''
  confirmItemId.value = ''
}

function clearSearch(): void {
  query.value = ''
  confirmItemId.value = ''
  searchRef.value?.focus()
}

function pick(item: QuickSendItem): void {
  const text = item.text.trim()
  if (!text) return
  emit('pick', text)
}

function openItemDialog(item: QuickSendItem | null): void {
  editingItem.value = item
  itemDialogShow.value = true
}

function submitItem(payload: { categoryId: string; text: string }): void {
  if (editingItem.value) {
    const target = items.value.find((item) => item.id === editingItem.value?.id)
    if (target) {
      target.text = payload.text
      target.categoryId = payload.categoryId
      target.updatedAt = Date.now()
    }
    message.success('已保存修改')
  } else {
    const now = Date.now()
    items.value.unshift({
      id: createQuickSendId('i'),
      categoryId: payload.categoryId,
      text: payload.text,
      createdAt: now,
      updatedAt: now
    })
    activeCategoryId.value = payload.categoryId
    message.success('已添加快捷语')
  }
  persist()
  editingItem.value = null
}

function removeItem(item: QuickSendItem): void {
  items.value = items.value.filter((entry) => entry.id !== item.id)
  confirmItemId.value = ''
  persist()
  message.success('已删除')
}

function createCategory(name: string): void {
  categories.value.push({ id: createQuickSendId('c'), name, isDefault: false })
  persist()
  message.success('已新建分类')
}

function renameCategory(id: string, name: string): void {
  const category = categories.value.find((entry) => entry.id === id)
  if (!category) return
  category.name = name
  persist()
  message.success('分类已重命名')
}

function removeCategory(id: string): void {
  if (id === DEFAULT_QUICK_SEND_CATEGORY_ID) return
  const removedName = categoryName(id)
  const removedCount = counts.value[id] || 0
  categories.value = categories.value.filter((category) => category.id !== id)
  items.value = items.value.filter((item) => item.categoryId !== id)
  if (activeCategoryId.value === id) activeCategoryId.value = DEFAULT_QUICK_SEND_CATEGORY_ID
  persist()
  message.success(`已删除「${removedName}」${removedCount ? `及 ${removedCount} 条话术` : ''}`)
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  // 弹窗自己处理 Esc：不在这里把整个面板也关掉。
  if (itemDialogShow.value || categoryDialogShow.value) return
  if (confirmItemId.value) {
    event.preventDefault()
    confirmItemId.value = ''
    return
  }
  emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  void nextTick(() => searchRef.value?.focus())
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <div class="quick-panel" role="dialog" aria-label="快捷发送">
    <header class="qp-head">
      <div class="qp-title">
        快捷发送
        <span class="qp-count">{{ totalCount }}</span>
      </div>
      <div class="qp-head-actions">
        <button
          type="button"
          title="管理分类"
          aria-label="管理分类"
          @click="categoryDialogShow = true"
        >
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
            />
            <circle cx="6" cy="4.5" r="1.5" stroke="currentColor" stroke-width="1.2" />
            <circle cx="10" cy="8" r="1.5" stroke="currentColor" stroke-width="1.2" />
            <circle cx="7" cy="11.5" r="1.5" stroke="currentColor" stroke-width="1.2" />
          </svg>
        </button>
        <button type="button" title="关闭（Esc）" aria-label="关闭" @click="emit('close')">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="m4.5 4.5 7 7M11.5 4.5l-7 7"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>
    </header>

    <div class="qp-search">
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="4.3" stroke="currentColor" stroke-width="1.3" />
        <path d="m10.2 10.2 3 3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
      </svg>
      <input
        ref="searchRef"
        v-model="query"
        type="text"
        placeholder="搜索快捷语（跨分类）"
        spellcheck="false"
        @input="confirmItemId = ''"
      />
      <button
        v-if="query"
        type="button"
        class="qp-search-clear"
        title="清空搜索"
        @click="clearSearch"
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="m4.5 4.5 7 7M11.5 4.5l-7 7"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>

    <div class="qp-body">
      <aside class="qp-cats">
        <div class="qp-cats-head">
          <span>分类</span>
          <button
            type="button"
            class="qp-cat-add"
            title="新建分类"
            aria-label="新建分类"
            @click="categoryDialogShow = true"
          >
            <PlusIcon />
          </button>
        </div>
        <div class="qp-cats-list">
          <button
            v-for="category in categories"
            :key="category.id"
            type="button"
            class="qp-cat"
            :class="{ active: !searching && category.id === activeCategoryId }"
            :title="category.name"
            @click="selectCategory(category.id)"
          >
            <span class="qp-cat-name">{{ category.name }}</span>
            <span class="qp-cat-num">{{ counts[category.id] || 0 }}</span>
          </button>
        </div>
      </aside>

      <section class="qp-main">
        <div v-if="searching" class="qp-note">
          在<b>全部分类</b>中搜索「{{ query.trim() }}」· {{ visibleItems.length }} 条
        </div>

        <div class="qp-list">
          <template v-if="visibleItems.length">
            <div v-for="item in visibleItems" :key="item.id">
              <div v-if="confirmItemId === item.id" class="qs-confirm">
                <span class="qs-confirm-text">
                  删除这条快捷语？
                  <small>删除后本地不可恢复</small>
                </span>
                <button type="button" class="qs-mini" @click="confirmItemId = ''">取消</button>
                <button type="button" class="qs-mini solid" @click="removeItem(item)">删除</button>
              </div>

              <div
                v-else
                class="qs-item"
                role="button"
                tabindex="0"
                title="点击填入输入框"
                @click="pick(item)"
                @keydown.enter.prevent="pick(item)"
                @keydown.space.prevent="pick(item)"
              >
                <span class="qs-marker" aria-hidden="true" />
                <div class="qs-body">
                  <p class="qs-text">{{ item.text }}</p>
                  <div v-if="searching" class="qs-meta">
                    <span class="qs-cat">{{ categoryName(item.categoryId) }}</span>
                  </div>
                </div>
                <div class="qs-actions">
                  <button
                    type="button"
                    title="编辑"
                    aria-label="编辑"
                    @click.stop="openItemDialog(item)"
                  >
                    <EditIcon />
                  </button>
                  <button
                    type="button"
                    class="danger"
                    title="删除"
                    aria-label="删除"
                    @click.stop="confirmItemId = item.id"
                  >
                    <TrashIcon />
                  </button>
                </div>
              </div>
            </div>
          </template>

          <div v-else class="qp-empty">
            <span class="qp-empty-icon" aria-hidden="true">
              <svg viewBox="0 0 20 20" fill="none">
                <path
                  d="M4 5.5h12v8H9.2L6 16.2v-2.7H4v-8Z"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
            <p>{{ emptyCopy.title }}</p>
            <small>{{ emptyCopy.hint }}</small>
            <button type="button" @click="openItemDialog(null)">{{ emptyCopy.action }}</button>
          </div>
        </div>
      </section>
    </div>

    <footer class="qp-foot">
      <button type="button" class="qp-add-item" @click="openItemDialog(null)">
        <PlusIcon />
        新建快捷语
      </button>
      <span class="qp-foot-hint">仅存本地 · 点击即填入输入框</span>
    </footer>

    <QuickSendItemDialog
      v-model:show="itemDialogShow"
      :categories="categories"
      :item="editingItem"
      :default-category-id="activeCategoryId"
      @submit="submitItem"
    />

    <QuickSendCategoryDialog
      v-model:show="categoryDialogShow"
      :categories="categories"
      :counts="counts"
      @create="createCategory"
      @rename="renameCategory"
      @remove="removeCategory"
    />
  </div>
</template>

<style scoped>
.quick-panel {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  width: min(588px, 100%);
  max-height: min(66vh, 520px);
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
  transform-origin: bottom left;
  animation: quick-panel-in 0.14s ease-out;
}

@keyframes quick-panel-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.985);
  }
}

.qp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 10px 10px 6px 14px;
}

.qp-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}

.qp-count {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--ec-canvas-inset);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.qp-head-actions {
  display: flex;
  gap: 2px;
  margin-left: auto;
}

.qp-head-actions button {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.qp-head-actions button:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.qp-head-actions svg {
  width: 15px;
  height: 15px;
}

.qp-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  height: 32px;
  box-sizing: border-box;
  margin: 4px 12px 8px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--ec-canvas-inset);
}

.qp-search:focus-within {
  border-color: color-mix(in srgb, var(--accent) 50%, transparent);
  background: color-mix(in srgb, var(--accent) 5%, var(--ec-canvas-inset));
}

.qp-search > svg {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  color: var(--text-muted);
}

.qp-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
}

.qp-search-clear {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.qp-search-clear:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.qp-search-clear svg {
  width: 11px;
  height: 11px;
}

.qp-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.qp-cats {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  width: 132px;
  min-height: 0;
  border-right: 1px solid var(--border);
  background: color-mix(in srgb, var(--ec-fg) 2%, transparent);
}

.qp-cats-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 8px 8px 4px 12px;
  color: var(--text-muted);
  font-size: 11px;
}

.qp-cat-add {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  margin-left: auto;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
}

.qp-cat-add:hover {
  background: var(--accent-soft);
}

.qp-cat-add svg {
  width: 12px;
  height: 12px;
}

.qp-cats-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-height: 0;
  overflow-y: auto;
  padding: 0 6px 8px;
}

.qp-cat {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  width: 100%;
  height: 30px;
  padding: 0 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.qp-cat:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.qp-cat.active {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 500;
}

.qp-cat-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.qp-cat-num {
  flex-shrink: 0;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}

.qp-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.qp-note {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 9px 14px 4px;
  color: var(--text-muted);
  font-size: 11.5px;
}

.qp-note b {
  color: var(--text);
  font-weight: 600;
}

.qp-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 8px 8px;
}

.qs-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  box-sizing: border-box;
  width: 100%;
  padding: 8px 8px 8px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition:
    background 0.12s ease,
    border-color 0.12s ease;
}

.qs-item:hover,
.qs-item:focus-visible {
  border-color: var(--border);
  background: var(--surface-hover);
  outline: none;
}

.qs-marker {
  align-self: stretch;
  flex-shrink: 0;
  width: 3px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--accent) 45%, transparent);
  opacity: 0;
  transition: opacity 0.12s ease;
}

.qs-item:hover .qs-marker,
.qs-item:focus-visible .qs-marker {
  opacity: 1;
}

.qs-body {
  flex: 1;
  min-width: 0;
}

.qs-text {
  display: -webkit-box;
  overflow: hidden;
  margin: 0;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  color: var(--text);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.qs-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.qs-cat {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--ec-canvas-inset);
  color: var(--text-muted);
  font-size: 10.5px;
}

.qs-actions {
  display: flex;
  flex-shrink: 0;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.qs-item:hover .qs-actions,
.qs-item:focus-within .qs-actions {
  opacity: 1;
}

.qs-actions button {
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

.qs-actions button:hover {
  background: color-mix(in srgb, var(--ec-fg) 10%, transparent);
  color: var(--text);
}

.qs-actions button.danger:hover {
  background: color-mix(in srgb, var(--error) 16%, transparent);
  color: var(--error);
}

.qs-actions svg {
  width: 14px;
  height: 14px;
}

.qs-confirm {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px 7px 11px;
  border: 1px solid color-mix(in srgb, var(--error) 34%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--error) 8%, transparent);
}

.qs-confirm-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
}

.qs-confirm-text small {
  margin-left: 6px;
  color: var(--text-muted);
  font-size: 10.5px;
}

.qs-mini {
  flex-shrink: 0;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.qs-mini:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.qs-mini.solid {
  border-color: transparent;
  background: var(--error);
  color: #fff;
}

.qs-mini.solid:hover {
  background: var(--error);
  filter: brightness(1.08);
}

.qp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 34px 16px 38px;
  color: var(--text-muted);
  text-align: center;
}

.qp-empty-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  margin-bottom: 10px;
  border-radius: 10px;
  background: var(--ec-canvas-inset);
  color: var(--text-muted);
}

.qp-empty-icon svg {
  width: 20px;
  height: 20px;
}

.qp-empty p {
  margin: 0 0 4px;
  color: var(--text);
  font-size: 12.5px;
}

.qp-empty small {
  display: block;
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.6;
}

.qp-empty > button {
  height: 28px;
  margin-top: 12px;
  padding: 0 12px;
  border: 1px solid color-mix(in srgb, var(--accent) 34%, transparent);
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.qp-empty > button:hover {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}

.qp-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--ec-fg) 2%, transparent);
}

.qp-add-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--accent) 26%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.qp-add-item:hover {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
}

.qp-add-item svg {
  width: 13px;
  height: 13px;
}

.qp-foot-hint {
  margin-left: auto;
  color: var(--text-muted);
  font-size: 10.5px;
}
</style>
