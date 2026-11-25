/**
 * 快捷发送的本地数据层。
 *
 * 话术完全是用户自己的东西，不上传服务端：读取、规范化、写回都在这里，
 * 组件只负责展示。存储用 localStorage，和主题、工作区列表保持同一套口径；
 * 读写失败时退回内存里的种子数据，保证面板不会打不开。
 */

export const QUICK_SEND_STORAGE_KEY = 'everybuddy.quickSend.v1'
export const DEFAULT_QUICK_SEND_CATEGORY_ID = 'c-default'
export const QUICK_SEND_TEXT_MAX = 2000
export const QUICK_SEND_CATEGORY_NAME_MAX = 12

export interface QuickSendCategory {
  id: string
  name: string
  isDefault: boolean
}

export interface QuickSendItem {
  id: string
  categoryId: string
  text: string
  createdAt: number
  updatedAt: number
}

export interface QuickSendState {
  version: 1
  categories: QuickSendCategory[]
  items: QuickSendItem[]
}

/** 首次打开时给几条通用话术，避免面板空着让人以为没功能。 */
function createSeed(): QuickSendState {
  const now = Date.now()
  const seeded: Array<[string, string]> = [
    ['继续执行下一步', '继续执行下一步'],
    ['scope', '先别改代码，把影响面和风险点列出来'],
    ['simpler', '用更简单的方案重做一次'],
    ['commit', '根据当前 diff 生成一条符合 conventional commits 的提交信息']
  ]
  return {
    version: 1,
    categories: [{ id: DEFAULT_QUICK_SEND_CATEGORY_ID, name: '默认分类', isDefault: true }],
    items: seeded.map(([key, text], index) => ({
      id: `i-seed-${key}`,
      categoryId: DEFAULT_QUICK_SEND_CATEGORY_ID,
      text,
      // 越靠后的种子排在列表后面；新建条目会插到最前面。
      createdAt: now + index,
      updatedAt: now + index
    }))
  }
}

export function createQuickSendId(prefix: 'c' | 'i' = 'i'): string {
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8)
  const fallback = Math.random().toString(36).slice(2, 10)
  return `${prefix}-${Date.now().toString(36)}-${random || fallback}`
}

function toTime(value: unknown): number {
  const time = Number(value)
  return Number.isFinite(time) && time > 0 ? time : Date.now()
}

function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

/**
 * 把磁盘/旧版本里可能写坏的 JSON 收束成可渲染状态：
 * 分类去重、默认分类必须存在且排第一；话术必须落在有效分类里。
 */
export function normalizeQuickSend(raw: unknown): QuickSendState {
  if (!raw || typeof raw !== 'object') return createSeed()
  const source = raw as { categories?: unknown; items?: unknown }
  if (!Array.isArray(source.categories) || !Array.isArray(source.items)) return createSeed()

  const seen = new Set<string>()
  const categories: QuickSendCategory[] = []
  for (const entry of source.categories) {
    if (!entry || typeof entry !== 'object') continue
    const cat = entry as { id?: unknown; name?: unknown }
    const id = String(cat.id || '').trim()
    const name = clampText(String(cat.name || '').trim(), QUICK_SEND_CATEGORY_NAME_MAX)
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    categories.push({ id, name, isDefault: id === DEFAULT_QUICK_SEND_CATEGORY_ID })
  }
  if (!seen.has(DEFAULT_QUICK_SEND_CATEGORY_ID)) {
    categories.unshift({ id: DEFAULT_QUICK_SEND_CATEGORY_ID, name: '默认分类', isDefault: true })
  } else {
    const index = categories.findIndex((cat) => cat.id === DEFAULT_QUICK_SEND_CATEGORY_ID)
    const [defaultCat] = categories.splice(index, 1)
    categories.unshift(defaultCat)
  }

  const validCategories = new Set(categories.map((cat) => cat.id))
  const itemIds = new Set<string>()
  const items: QuickSendItem[] = []
  for (const entry of source.items) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as { id?: unknown; categoryId?: unknown; text?: unknown }
    const text = clampText(String(item.text || '').trim(), QUICK_SEND_TEXT_MAX)
    if (!text) continue
    let id = String(item.id || '').trim()
    if (!id || itemIds.has(id)) id = createQuickSendId('i')
    const categoryId = String(item.categoryId || '')
    items.push({
      id,
      categoryId: validCategories.has(categoryId) ? categoryId : DEFAULT_QUICK_SEND_CATEGORY_ID,
      text,
      createdAt: toTime((entry as { createdAt?: unknown }).createdAt),
      updatedAt: toTime((entry as { updatedAt?: unknown }).updatedAt)
    })
    itemIds.add(id)
  }

  return { version: 1, categories, items }
}

export function loadQuickSend(): QuickSendState {
  try {
    const raw = localStorage.getItem(QUICK_SEND_STORAGE_KEY)
    if (!raw) return createSeed()
    return normalizeQuickSend(JSON.parse(raw))
  } catch {
    // 文件缺失、JSON 损坏或 localStorage 不可用：按首次使用处理。
    return createSeed()
  }
}

/** 写回本地；失败时返回 false，由调用方提示「只在本次生效」。 */
export function saveQuickSend(state: QuickSendState): boolean {
  try {
    localStorage.setItem(
      QUICK_SEND_STORAGE_KEY,
      JSON.stringify({ version: 1, categories: state.categories, items: state.items })
    )
    return true
  } catch {
    return false
  }
}
