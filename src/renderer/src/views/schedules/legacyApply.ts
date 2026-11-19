import type { LegacyScheduleTask } from '../../../../shared/schedule'
import type { LegacyPlan } from './legacyMatch'

/** 导入发起时的登录身份。每次 await 之后都要确认没有换账号。 */
export interface LegacyIdentity {
  apiBase: string
  apiKey: string
  clientId: string
  userId: string
}

export interface LegacyApplyInput {
  /** 已经规划好的导入清单，由调用方用 planLegacyImport 生成。 */
  plan: LegacyPlan
  /** 发起导入时的身份，用于判断期间是否换账号。 */
  identity: LegacyIdentity
  /** 读取当前身份。 */
  captureIdentity: () => LegacyIdentity
  /** 已经导入过的旧任务 id，按发起时的身份读取。 */
  marked: ReadonlySet<string>
  /** 每成功上传一个旧任务就立刻持久化标记。 */
  saveMarked: (ids: Set<string>) => void
  /** 上传一个旧任务；由调用方负责补齐空间并默认停用。 */
  save: (task: LegacyScheduleTask) => Promise<void>
}

export interface LegacyApplyResult {
  imported: number
  alreadyImported: number
  duplicate: number
  skipped: number
  failed: number
  ambiguous: boolean
  /** 导入过程中账号变更，剩余任务未上传，可以在原账号重新导入。 */
  aborted: boolean
}

export function sameIdentity(left: LegacyIdentity, right: LegacyIdentity): boolean {
  return (
    left.apiBase === right.apiBase &&
    left.apiKey === right.apiKey &&
    left.clientId === right.clientId &&
    left.userId === right.userId
  )
}

/**
 * 执行一次导入：只上传属于当前空间的旧任务。
 * 成功一个就落一次幂等标记；失败不标记，下次重试只补失败的部分。
 */
export async function applyLegacyImport(input: LegacyApplyInput): Promise<LegacyApplyResult> {
  const marked = new Set(input.marked)
  const plan = input.plan
  const result: LegacyApplyResult = {
    imported: 0,
    alreadyImported: plan.alreadyImported,
    duplicate: plan.duplicate,
    skipped: plan.skipped,
    failed: 0,
    ambiguous: plan.ambiguous,
    aborted: false
  }
  for (const item of plan.importable) {
    // 每次上传前确认身份：换账号后不再把旧任务传到新账号。
    if (!sameIdentity(input.identity, input.captureIdentity())) {
      result.aborted = true
      break
    }
    try {
      await input.save(item.task)
      marked.add(item.task.legacyId)
      input.saveMarked(marked)
      result.imported += 1
    } catch {
      // 失败不标记，用户再次导入时会重试。
      result.failed += 1
    }
    if (!sameIdentity(input.identity, input.captureIdentity())) {
      // 请求已发出，结果落回发起时的身份；剩余任务等原账号登录后再导入。
      result.aborted = true
      break
    }
  }
  return result
}
