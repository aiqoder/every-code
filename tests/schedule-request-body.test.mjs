/**
 * 调度请求体与 tick 对齐回归。
 *
 * 运行：node --experimental-strip-types tests/schedule-request-body.test.mjs
 *
 * 纯函数测试：不启动服务端、不写文件。重点验证 nextRunAt 的「省略」和「显式空」不同，
 * 以及 tick 返回未知任务时不静默丢弃。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clientNextRunAt,
  defaultRule,
  enableBody,
  finishRunBody,
  resolveTicks
} from '../src/shared/schedule.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(
  readFileSync(resolve(here, 'fixtures/schedule-request-bodies.json'), 'utf8')
)

let failed = 0
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

// 本地时间 2026-03-10 08:00（周二），每天 09:00 的规则。
const now = new Date(2026, 2, 10, 8, 0, 0)
const daily = { ...defaultRule(), repeat: 'daily', time: '09:00' }

const next = clientNextRunAt(daily, '', now)
check('按本机时区算下次执行', next === new Date(2026, 2, 10, 9, 0, 0).toISOString(), next)

const none = clientNextRunAt(
  { ...daily, repeat: 'once', onceAt: new Date(2026, 2, 9, 9, 0, 0).toISOString() },
  '',
  now
)
check('已过期的单次任务返回空串', none === '')

const finishScheduled = finishRunBody({ status: 'success', summary: 'ok' }, next)
check('计划运行显式带 nextRunAt', finishScheduled.nextRunAt === next)

const finishCleared = finishRunBody({ status: 'failed', error: 'x' }, '')
check(
  '算不出后续执行时显式为空串而不是省略',
  Object.prototype.hasOwnProperty.call(finishCleared, 'nextRunAt') && finishCleared.nextRunAt === ''
)

const finishManual = finishRunBody({ status: 'success', summary: 'ok' }, undefined)
check(
  '手动运行省略 nextRunAt',
  !Object.prototype.hasOwnProperty.call(finishManual, 'nextRunAt'),
  JSON.stringify(finishManual)
)
check('结束请求保留状态与摘要', finishManual.status === 'success' && finishManual.summary === 'ok')

const enabled = enableBody(true, next)
check('启用时带上本机计算的 nextRunAt', enabled.nextRunAt === next && enabled.enabled === true)

const disabled = enableBody(false, '')
check(
  '停用时显式空串',
  Object.prototype.hasOwnProperty.call(disabled, 'nextRunAt') && disabled.nextRunAt === ''
)
check(
  '未提供 nextRunAt 时省略字段',
  !Object.prototype.hasOwnProperty.call(enableBody(true), 'nextRunAt')
)

// fixture 断言：请求体字段「省略」和「显式空串」必须可区分。
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function summarize(body) {
  return {
    hasNextRunAt: Object.prototype.hasOwnProperty.call(body, 'nextRunAt'),
    nextRunAtIsEmpty: body.nextRunAt === ''
  }
}
const manualSummary = summarize(finishManual)
check(
  'fixture：手动结束省略 nextRunAt',
  manualSummary.hasNextRunAt === fixture.finish.manual.hasNextRunAt,
  JSON.stringify(manualSummary)
)
check(
  'fixture：计划结束带有非空 nextRunAt',
  summarize(finishScheduled).nextRunAtIsEmpty === false &&
    fixture.finish.scheduledWithNext.nextRunAtIsEmpty === false
)
check(
  'fixture：计划耗尽显式空串',
  summarize(finishCleared).hasNextRunAt &&
    summarize(finishCleared).nextRunAtIsEmpty === fixture.finish.scheduledExhausted.nextRunAtIsEmpty
)
check(
  'fixture：启用带本机时刻',
  summarize(enabled).hasNextRunAt === fixture.enable.enabledWithNext.hasNextRunAt
)
check(
  'fixture：停用显式空串',
  summarize(disabled).nextRunAtIsEmpty === fixture.enable.disabled.nextRunAtIsEmpty
)
check(
  'fixture：缺省启用省略 nextRunAt',
  summarize(enableBody(true)).hasNextRunAt === fixture.enable.omitted.hasNextRunAt
)

// tick 对齐：已知任务正常执行，未知任务不静默丢弃。
const tasks = [{ id: 't1' }, { id: 't2' }]
const runs = [
  { id: 'r1', taskId: 't1' },
  { id: 'r-orphan', taskId: 'gone' }
]
const resolved = resolveTicks(runs, tasks)
check('已知任务保留为待执行', resolved.fires.map((item) => item.run.id).join(',') === 'r1')
check(
  '未知任务的运行交给调用方处理',
  resolved.missing.map((run) => run.id).join(',') === 'r-orphan'
)

// 刷新后任务出现：同一条运行应变成可执行，而不是失败。
const retried = resolveTicks(resolved.missing, [{ id: 'gone' }])
check('刷新后补到任务即可执行', retried.fires.length === 1 && retried.missing.length === 0)
// 刷新后仍没有：调用方应结束成失败，之后不再出现在 missing。
const stillMissing = resolveTicks(resolved.missing, [{ id: 't1' }])
check('刷新后仍未知则保持待结束', stillMissing.missing.length === 1)

if (failed > 0) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
