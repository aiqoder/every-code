/**
 * 工作空间图标：存服务端的是图标标识（如 folder），渲染交给 WorkspaceIcon 组件。
 * 旧版本存的是 emoji，读取时统一换算成标识，避免历史数据变成空白图标。
 */
export const WORKSPACE_ICONS = [
  { key: 'folder', label: '文件夹' },
  { key: 'code', label: '代码' },
  { key: 'rocket', label: '火箭' },
  { key: 'bulb', label: '灵感' },
  { key: 'palette', label: '设计' },
  { key: 'book', label: '文档' },
  { key: 'flask', label: '实验' },
  { key: 'sprout', label: '成长' },
  { key: 'target', label: '目标' },
  { key: 'home', label: '主页' },
  { key: 'sliders', label: '工具' },
  { key: 'sparkle', label: '精选' }
] as const

export type WorkspaceIconKey = (typeof WORKSPACE_ICONS)[number]['key']

export const DEFAULT_WORKSPACE_ICON: WorkspaceIconKey = 'folder'

/** 旧版本的 emoji 图标，换算到对应的新标识。 */
const LEGACY_ICONS: Record<string, WorkspaceIconKey> = {
  '📁': 'folder',
  '💻': 'code',
  '🚀': 'rocket',
  '💡': 'bulb',
  '🎨': 'palette',
  '📚': 'book',
  '🔬': 'flask',
  '🌱': 'sprout',
  '🎯': 'target',
  '🏠': 'home',
  '🛠️': 'sliders',
  '🛠': 'sliders',
  '✨': 'sparkle'
}

const KEYS = new Set<string>(WORKSPACE_ICONS.map((item) => item.key))

export function isWorkspaceIconKey(value: unknown): value is WorkspaceIconKey {
  return typeof value === 'string' && KEYS.has(value)
}

/** 未知值（空、旧 emoji、被改坏的字符串）一律回落到默认图标。 */
export function normalizeWorkspaceIcon(icon?: string | null): WorkspaceIconKey {
  const value = (icon || '').trim()
  if (isWorkspaceIconKey(value)) return value
  return LEGACY_ICONS[value] || DEFAULT_WORKSPACE_ICON
}

export function workspaceIconLabel(icon?: string | null): string {
  const key = normalizeWorkspaceIcon(icon)
  return WORKSPACE_ICONS.find((item) => item.key === key)?.label || '文件夹'
}
