/**
 * 项目目录的显示名：优先用用户起的名字，没有则取末级文件夹名。
 * 空路径表示「还没建项目」，返回空串，由调用方决定占位文案。
 */
export function folderLabel(path: string, customName = ''): string {
  const value = (path || '').trim()
  if (!value) return ''
  const name = (customName || '').trim()
  if (name) return name
  const parts = value.split(/[/\\]/).filter((part) => part.length > 0)
  return parts[parts.length - 1] || value
}

function dateParts(value?: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec((value || '').trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (!year || !month || !day) return null
  return [year, month, day]
}

/**
 * 会话的时间提示：今天叫「最近」，昨天单独说，今年内只看月日，
 * 跨年才带上年份。无法识别时返回空串，由调用方决定是否隐藏。
 */
export function relativeDayLabel(value?: string, now = new Date()): string {
  const parts = dateParts(value)
  if (!parts) return ''
  const [year, month, day] = parts
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const target = new Date(year, month - 1, day)
  const days = Math.round((today.getTime() - target.getTime()) / 86_400_000)
  if (days <= 0) return '最近'
  if (days === 1) return '昨天'
  if (year === now.getFullYear()) return `${month}月${day}日`
  return `${year}年${month}月${day}日`
}
