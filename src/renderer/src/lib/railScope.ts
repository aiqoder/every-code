const SCOPE_KEY = 'everycode:lastScope'

/**
 * 侧栏最近一次停留的分组作用域。
 * 能力中心不挂在分组下，撤掉主窗口后也没有「分组列表」页，
 * 所以把最近访问的分组记下来，切页签或重开窗口时还能回到原来的地方。
 * null 表示未分组作用域。
 */
export function readRailScope(): number | null {
  try {
    const raw = localStorage.getItem(SCOPE_KEY)
    if (!raw) return null
    const id = Number(raw)
    return Number.isSafeInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

export function writeRailScope(id: number | null): void {
  try {
    if (id && id > 0) localStorage.setItem(SCOPE_KEY, String(id))
    else localStorage.removeItem(SCOPE_KEY)
  } catch {
    // 隐私模式等场景写不进去，忽略即可。
  }
}
