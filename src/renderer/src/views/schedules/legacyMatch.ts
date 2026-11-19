import type { LegacyScheduleTask, ScheduleRule, ScheduledTask } from '../../../../shared/schedule'

/** 内容去重键：由调用方传入，和迁移共用同一个实现。 */
export type LegacyKeyOf = (task: {
  name: string
  prompt: string
  workspace: string
  agentId: string
  modelId: number | null
  rule: ScheduleRule
}) => string

/** 路径按哪个系统归一：Windows 大小写不敏感，其余系统保留大小写。 */
export type PathStyle = 'windows' | 'posix'

export interface LegacyBinding {
  id: number
  path: string
}

export type LegacyPlanStatus = 'import' | 'imported' | 'duplicate' | 'skipped'

export interface LegacyPlanItem {
  task: LegacyScheduleTask
  status: LegacyPlanStatus
  /** 跳过原因或重复说明，用于向用户解释。 */
  reason: string
}

export interface LegacyPlan {
  items: LegacyPlanItem[]
  /** 真正需要上传的旧任务。 */
  importable: LegacyPlanItem[]
  /** 之前已经导入过的旧任务 id。 */
  alreadyImported: number
  /** 服务端当前空间已有同内容任务。 */
  duplicate: number
  /** 不属于当前空间、缺字段或已过期。 */
  skipped: number
  /** 旧文件里规则损坏的条目数。 */
  invalid: number
  /** 旧文件里保留在原处的运行记录数。 */
  runs: number
  /** 当前空间目录同时绑定到其他空间：仍按当前空间导入，但要提示用户。 */
  ambiguous: boolean
  /** 归一后的当前空间目录；当前空间没有登记目录时为空。 */
  currentPath: string
  /** 归一后的空间目录集合：空间在上、目录在下，旧任务落在其中任一目录都算本空间。 */
  currentPaths: string[]
}

export interface LegacyPlanInput {
  tasks: LegacyScheduleTask[]
  invalid: number
  runs: number
  currentWorkspaceId: number
  /** 当前空间正在使用的目录（用于兼容单目录调用）。 */
  currentPath: string
  /** 当前空间下的全部目录；缺省时只用 currentPath。 */
  currentPaths?: string[]
  /** 本机显式绑定的「目录 → 空间」，只用于判断目录是否还属于其他空间。 */
  bindings: LegacyBinding[]
  marked: ReadonlySet<string>
  /** 当前空间已有的任务，用于内容去重。只允许导入当前空间，所以不需要跨空间列表。 */
  existing: ScheduledTask[]
  now: number
  style: PathStyle
  keyOf: LegacyKeyOf
}

/** 只有 Windows 路径大小写不敏感；Linux/macOS 上保留原样，避免错配。 */
export function detectPathStyle(platform: string): PathStyle {
  return /^win/i.test(platform.trim()) ? 'windows' : 'posix'
}

/** 归一目录用于比较：Windows 统一分隔符并忽略大小写，其他系统只去掉末尾分隔符。 */
export function normalizePath(path: string, style: PathStyle): string {
  const text = path.trim()
  if (!text) return ''
  const unified = style === 'windows' ? text.replace(/\\/g, '/').replace(/\/+/g, '/') : text
  const stripped = unified.replace(/\/+$/, '')
  const result = stripped || '/'
  return style === 'windows' ? result.toLowerCase() : result
}

/** 同一个目录可能绑定到多个空间，这里保留全部空间 id，不做先到先得。 */
export function buildBindings(entries: LegacyBinding[], style: PathStyle): Map<string, number[]> {
  const found = new Map<string, number[]>()
  for (const entry of entries) {
    if (!Number.isInteger(entry.id) || entry.id <= 0) continue
    const key = normalizePath(entry.path, style)
    if (!key) continue
    const ids = found.get(key) || []
    if (!ids.includes(entry.id)) ids.push(entry.id)
    found.set(key, ids)
  }
  return found
}

/** 旧任务是否还能作为新任务保存，返回不能迁移的原因。 */
export function legacySkipReason(task: LegacyScheduleTask, now: number): string {
  if (!task.name.trim()) return '缺少名称'
  if (!task.prompt.trim()) return '缺少提示词'
  if (!task.agentId.trim()) return '缺少智能体'
  if (task.rule.repeat === 'once') {
    const at = new Date(task.rule.onceAt).getTime()
    if (!Number.isFinite(at) || at <= now) return '单次任务已过期'
  }
  return ''
}

/**
 * 规划一次导入：用户已经在当前空间点了「导入旧任务」，
 * 所以只会把执行目录属于当前空间的旧任务上传到当前空间。
 * 同一目录绑定多个空间时不做任意选择，按用户当前选定的空间导入并标记 ambiguous。
 */
export function planLegacyImport(input: LegacyPlanInput): LegacyPlan {
  const currentKeys = new Set<string>()
  for (const path of [input.currentPath, ...(input.currentPaths || [])]) {
    const key = normalizePath(path, input.style)
    if (key) currentKeys.add(key)
  }
  const bindings = buildBindings(input.bindings, input.style)
  let ambiguous = false
  for (const key of currentKeys) {
    const owners = bindings.get(key) || []
    if (owners.some((id) => id !== input.currentWorkspaceId)) ambiguous = true
  }
  const known = new Set(input.existing.map((task) => input.keyOf(task)))
  const items: LegacyPlanItem[] = []
  let alreadyImported = 0
  let duplicate = 0
  let skipped = 0

  for (const task of input.tasks) {
    if (input.marked.has(task.legacyId)) {
      alreadyImported += 1
      items.push({ task, status: 'imported', reason: '之前已经导入过' })
      continue
    }
    const reason = legacySkipReason(task, input.now)
    if (reason) {
      skipped += 1
      items.push({ task, status: 'skipped', reason })
      continue
    }
    const key = normalizePath(task.workspace, input.style)
    if (!key) {
      skipped += 1
      items.push({ task, status: 'skipped', reason: '旧任务没有记录执行目录' })
      continue
    }
    if (currentKeys.size === 0) {
      skipped += 1
      items.push({ task, status: 'skipped', reason: '当前空间没有登记执行目录' })
      continue
    }
    if (!currentKeys.has(key)) {
      skipped += 1
      items.push({ task, status: 'skipped', reason: '不属于当前空间' })
      continue
    }
    const contentKey = input.keyOf(task)
    if (known.has(contentKey)) {
      duplicate += 1
      items.push({ task, status: 'duplicate', reason: '当前空间已有同内容任务' })
      continue
    }
    known.add(contentKey)
    items.push({ task, status: 'import', reason: '' })
  }

  const firstKey = normalizePath(input.currentPath, input.style) || [...currentKeys][0] || ''
  return {
    items,
    importable: items.filter((item) => item.status === 'import'),
    alreadyImported,
    duplicate,
    skipped,
    invalid: input.invalid,
    runs: input.runs,
    ambiguous,
    currentPath: firstKey,
    currentPaths: [...currentKeys]
  }
}
