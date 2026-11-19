/**
 * 旧版本本地任务解析回归。
 *
 * 运行：node --experimental-strip-types tests/schedule-legacy.test.mjs
 *
 * 只读 fixture，不接触真实 userData、不启动服务端、不写任何文件。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseLegacySchedules } from '../src/main/schedule/legacyStore.ts'
import { legacyTaskDraft, legacyTaskKey } from '../src/shared/schedule.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(resolve(here, 'fixtures/legacy-schedules.json'), 'utf8'))

let failed = 0
/** 记录一条断言结果。 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

const snapshot = parseLegacySchedules(fixture)

check('跳过缺 id 和规则损坏的条目', snapshot.invalid === 2, `invalid=${snapshot.invalid}`)
check('保留可迁移任务数量', snapshot.tasks.length === 3, `tasks=${snapshot.tasks.length}`)
check('统计旧运行记录但不迁移', snapshot.runs === 2, `runs=${snapshot.runs}`)

const weekly = snapshot.tasks.find((task) => task.legacyId === 'legacy-ok-weekly')
check(
  '保留名称/提示/智能体/模型',
  Boolean(
    weekly &&
    weekly.name === '每周工作周报' &&
    weekly.prompt === '根据本周改动生成周报' &&
    weekly.agentId === 'coding-agent' &&
    weekly.agentName === '编程助手' &&
    weekly.modelId === 12
  )
)
check(
  '保留规则',
  Boolean(
    weekly &&
    weekly.rule.repeat === 'weekly' &&
    weekly.rule.time === '17:00' &&
    weekly.rule.weekdays[0] === 5
  )
)
check(
  '保留目录与启用状态',
  Boolean(weekly && weekly.workspace === '/Users/mock/EveryBuddy' && weekly.enabled === true)
)
check(
  '保留上次运行摘要字段',
  Boolean(weekly && weekly.lastStatus === 'success' && weekly.lastRunAt)
)

const daily = snapshot.tasks.find((task) => task.legacyId === 'legacy-daily')
check('停用任务仍被迁移', Boolean(daily && daily.enabled === false))
check('空 modelId 归一为 null', Boolean(daily && daily.modelId === null))
check(
  '保留失败状态',
  Boolean(daily && daily.lastStatus === 'failed' && daily.lastError === '错过执行时间')
)

const clamped = snapshot.tasks.find((task) => task.legacyId === 'legacy-clamped')
check(
  '越界规则被收敛到合法范围',
  Boolean(
    clamped &&
    clamped.rule.intervalMinutes === 5 &&
    clamped.rule.time === '09:00' &&
    clamped.rule.month === 12 &&
    clamped.rule.day === 1 &&
    clamped.rule.weekdays.join(',') === '1,3' &&
    clamped.rule.monthDays.join(',') === '31'
  ),
  clamped ? JSON.stringify(clamped.rule) : 'missing'
)
check('非字符串 agentName 归一为空', Boolean(clamped && clamped.agentName === ''))
check('非法 lastStatus 归一为 null', Boolean(clamped && clamped.lastStatus === null))
check('未启用字段默认启用', Boolean(clamped && clamped.enabled === true))

const draft = legacyTaskDraft(weekly, 7)
check(
  '草稿保留迁移字段并带上空间',
  draft.workspaceId === 7 &&
    draft.kind === 'scheduled' &&
    draft.name === weekly.name &&
    draft.prompt === weekly.prompt &&
    draft.agentId === weekly.agentId &&
    draft.modelId === weekly.modelId &&
    draft.workspace === weekly.workspace &&
    draft.rule.repeat === 'weekly'
)
check('草稿规则是副本', draft.rule.weekdays !== weekly.rule.weekdays)
check('导入草稿默认停用', draft.enabled === false)
check(
  '需要时可显式保留原启用状态',
  legacyTaskDraft(weekly, 7, { enabled: weekly.enabled }).enabled === true
)

check(
  '去重键按内容区分',
  legacyTaskKey(weekly) !== legacyTaskKey(daily) &&
    legacyTaskKey(weekly) === legacyTaskKey({ ...weekly, legacyId: 'other' })
)
check(
  '同名称/提示/目录/智能体但规则不同不算重复',
  legacyTaskKey(weekly) !==
    legacyTaskKey({
      ...weekly,
      rule: { ...weekly.rule, repeat: 'daily', weekdays: [] }
    })
)
check('模型不同不算重复', legacyTaskKey(weekly) !== legacyTaskKey({ ...weekly, modelId: 13 }))
check(
  '规则字段顺序不影响去重键',
  legacyTaskKey(weekly) ===
    legacyTaskKey({
      ...weekly,
      rule: {
        endDate: '',
        startDate: '',
        day: weekly.rule.day,
        month: weekly.rule.month,
        monthDays: [...weekly.rule.monthDays],
        weekdays: [...weekly.rule.weekdays],
        onceAt: weekly.rule.onceAt,
        time: weekly.rule.time,
        intervalMinutes: weekly.rule.intervalMinutes,
        repeat: weekly.rule.repeat
      }
    })
)

const twice = parseLegacySchedules(fixture)
check('重复解析结果稳定', JSON.stringify(twice) === JSON.stringify(snapshot))

check(
  '空输入按无旧任务处理',
  (() => {
    const empty = parseLegacySchedules(undefined)
    return empty.tasks.length === 0 && empty.invalid === 0 && empty.runs === 0
  })()
)

if (failed > 0) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
