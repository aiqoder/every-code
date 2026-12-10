import { saveScheduleTask } from '@/api/schedules'
import { useSessionStore } from '@/stores/sessionStore'
import { DEFAULT_AGENT_LABEL, isLegacyBuiltinKey } from '@shared/builtinAgent'
import { legacyTaskDraft, legacyTaskKey, type ScheduleDraft } from '@shared/schedule'
import type { LegacyScheduleRead, LegacyScheduleSnapshot, ScheduledTask } from '@shared/schedule'
import {
  applyLegacyImport,
  sameIdentity,
  type LegacyApplyResult,
  type LegacyIdentity
} from './legacyApply'
import {
  detectPathStyle,
  planLegacyImport,
  type LegacyBinding,
  type LegacyPlan,
  type PathStyle
} from './legacyMatch'

/** 只读摘要：给页面决定是否提示「导入旧任务」，不写任何数据。 */
export async function readLegacySummary(): Promise<LegacyScheduleRead | null> {
  if (!window.api?.schedule) return null
  return window.api.schedule.legacyTasks().catch(() => null)
}

/** 导入结果：用于页面汇报，不静默假称迁完。 */
export interface LegacyImportResult extends LegacyApplyResult {
  fileFound: boolean
  filePath: string
  /** 旧文件里保留在原处的运行记录数量。 */
  runs: number
}

const markerPrefix = 'everycode.schedule-migrated:'

function captureIdentity(): LegacyIdentity {
  const session = useSessionStore()
  return {
    apiBase: session.apiBase,
    apiKey: session.apiKey,
    clientId: session.clientId,
    userId: String(session.user?.id ?? '')
  }
}

/** 幂等标记固定用发起时的身份，切账号后返回的响应也不会写到新账号名下。 */
function markerKeyOf(identity: LegacyIdentity): string {
  return `${markerPrefix}${identity.apiBase}|${identity.userId}|${identity.clientId}`
}

function readMarked(key: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]')
    return new Set(Array.isArray(raw) ? raw.filter((item) => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

function writeMarked(key: string, ids: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]))
  } catch {
    // localStorage 不可用时本次仍继续导入；下次重复创建由内容去重兜住。
  }
}

/**
 * 本机登记过该目录的空间，只用于提示「同目录多空间」。
 * 新版本按空间保存目录列表（workspace-dirs），旧版本是单个路径（workspace-path），两种都读。
 */
function boundBindings(identity: LegacyIdentity): LegacyBinding[] {
  const scope = `${identity.apiBase}:${identity.userId}:${identity.clientId}:`
  const legacyPrefix = `everycode.workspace-path:${scope}`
  const dirsPrefix = `everycode.workspace-dirs:${scope}`
  const found: LegacyBinding[] = []
  const push = (id: number, path: unknown): void => {
    if (typeof path !== 'string' || !path.trim()) return
    found.push({ id, path: path.trim() })
  }
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) || ''
      if (key.startsWith(legacyPrefix)) {
        const id = Number(key.slice(legacyPrefix.length))
        if (!Number.isInteger(id) || id <= 0) continue
        push(id, localStorage.getItem(key) || '')
        continue
      }
      if (!key.startsWith(dirsPrefix)) continue
      const id = Number(key.slice(dirsPrefix.length))
      if (!Number.isInteger(id) || id <= 0) continue
      let list: unknown
      try {
        list = JSON.parse(localStorage.getItem(key) || '[]')
      } catch {
        list = []
      }
      if (!Array.isArray(list)) continue
      for (const path of list) push(id, path)
    }
  } catch {
    // localStorage 不可用时按没有其他绑定处理。
  }
  return found
}

/** Windows 路径大小写不敏感，其余系统按原样比较。 */
function platformName(): string {
  if (typeof navigator === 'undefined') return ''
  return navigator.platform || navigator.userAgent || ''
}

export interface LegacyImportOptions {
  /** 用户当前选中的空间：导入目标就是这个空间，不做跨空间猜测。 */
  workspaceId: number
  /** 当前空间的执行目录。为空时无法判断旧任务归属，直接不导入。 */
  currentPath: string
  /** 当前空间下的全部目录；缺省时只用 currentPath。 */
  currentPaths?: string[]
  /** 当前空间已有的任务，用于内容去重。 */
  existing: ScheduledTask[]
  /** 读取旧文件的函数，测试或重试时可替换。 */
  read?: () => Promise<LegacyScheduleRead | null>
  style?: PathStyle
}

/**
 * 用户明确点击「导入旧任务」后才调用：
 * - 只读取旧文件，绝不修改或删除；
 * - 只导入执行目录等于当前空间目录的旧任务，且全部默认停用；
 * - 成功的旧任务 id 立即写入幂等标记，失败的下次可以重试；
 * - 历史运行记录留在原文件里，不伪造服务端记录。
 */
export async function importLegacyTasks(
  options: LegacyImportOptions
): Promise<LegacyImportResult | null> {
  const session = useSessionStore()
  // 0 是未分组作用域，旧任务本来就归属未分配，同样允许导入。
  if (!session.loggedIn || !Number.isInteger(options.workspaceId) || options.workspaceId < 0) {
    return null
  }
  if (typeof window === 'undefined') return null
  if (!options.style && !window.api?.schedule) return null
  const identity = captureIdentity()
  const read = options.read || (() => window.api.schedule.legacyTasks())
  const style = options.style || detectPathStyle(platformName())
  const payload = await read().catch(() => null)
  // 读旧文件期间换了账号：旧文件属于本机，但目标账号已经变了，必须重新确认。
  if (!sameIdentity(identity, captureIdentity())) return null
  if (!payload?.fileFound) {
    return {
      fileFound: false,
      filePath: payload?.filePath || '',
      imported: 0,
      alreadyImported: 0,
      duplicate: 0,
      skipped: payload?.invalid || 0,
      failed: 0,
      runs: payload?.runs || 0,
      ambiguous: false,
      aborted: false
    }
  }
  const markerKey = markerKeyOf(identity)
  const marked = readMarked(markerKey)
  const plan = planLegacyImport({
    tasks: payload.tasks,
    invalid: payload.invalid,
    runs: payload.runs,
    currentWorkspaceId: options.workspaceId,
    currentPath: options.currentPath,
    currentPaths: options.currentPaths,
    bindings: boundBindings(identity),
    marked,
    existing: options.existing,
    now: Date.now(),
    style,
    keyOf: legacyKeyOf
  })
  const applied = await applyLegacyImport({
    plan,
    identity,
    captureIdentity,
    marked,
    saveMarked: (ids) => writeMarked(markerKey, ids),
    // 导入任务默认停用：升级后不按旧计划自动执行，由用户确认后再启用。
    save: (task) =>
      saveScheduleTask(
        currentBuiltinDraft(legacyTaskDraft(task, options.workspaceId)),
        identity.clientId
      ).then(() => undefined)
  })
  return {
    fileFound: true,
    filePath: payload.filePath,
    runs: payload.runs,
    ...applied
  }
}

/**
 * 旧任务里的 coding-agent / eb_agent_ 是已下线的前端内置智能体；
 * 导入时清空 agentId，交给服务端用管理员配置的默认智能体。
 */
function currentBuiltinDraft(draft: ScheduleDraft): ScheduleDraft {
  if (!isLegacyBuiltinKey(draft.agentId)) return draft
  return { ...draft, agentId: '', agentName: DEFAULT_AGENT_LABEL }
}

/**
 * 去重键把旧内置标识归一成空值：
 * 旧文件里是 coding-agent，新读到的服务端任务也已归一成空。
 */
function legacyKeyOf(task: Parameters<typeof legacyTaskKey>[0]): string {
  if (!isLegacyBuiltinKey(task.agentId)) return legacyTaskKey(task)
  return legacyTaskKey({ ...task, agentId: '' })
}

/** 同一时间只允许一次导入，避免连点造成重复上传。 */
let pending: { key: string; task: Promise<LegacyImportResult | null> } | null = null

export function importLegacyTasksOnce(
  options: LegacyImportOptions
): Promise<LegacyImportResult | null> {
  const key = `${options.workspaceId}|${options.currentPath}`
  // 正在导入别的空间时不并行上传，避免结果和确认信息串台。
  if (pending) return pending.key === key ? pending.task : Promise.resolve(null)
  const task = importLegacyTasks(options).finally(() => {
    pending = null
  })
  pending = { key, task }
  return task
}

/** 供确认弹窗展示：本次会导入哪些旧任务，不写数据。 */
export function previewLegacyImport(
  payload: LegacyScheduleSnapshot & { fileFound: boolean },
  options: Omit<LegacyImportOptions, 'read' | 'style'>,
  style = detectPathStyle(platformName())
): LegacyPlan {
  const identity = captureIdentity()
  return planLegacyImport({
    tasks: payload.tasks,
    invalid: payload.invalid,
    runs: payload.runs,
    currentWorkspaceId: options.workspaceId,
    currentPath: options.currentPath,
    currentPaths: options.currentPaths,
    bindings: boundBindings(identity),
    marked: readMarked(markerKeyOf(identity)),
    existing: options.existing,
    now: Date.now(),
    style,
    keyOf: legacyKeyOf
  })
}
