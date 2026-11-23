/**
 * 重复规则推进回归：每天 / 工作日 / 每周多选 / 每月，月底与跨年。
 *
 * 运行：node --experimental-strip-types tests/todo-repeat.test.mjs
 */
import { nextOccurrence, repeatLabel } from '../src/shared/todo.ts'

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

function local(year, month, day, hour = 18, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0)
}

function same(date, year, month, day, hour = 18, minute = 0) {
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hour &&
    date.getMinutes() === minute
  )
}

const daily = { type: 'daily', weekdays: [], monthDay: null }
const workday = { type: 'workday', weekdays: [], monthDay: null }
const weekly = { type: 'weekly', weekdays: [1, 3], monthDay: null }
const monthly = { type: 'monthly', weekdays: [], monthDay: 31 }

// 每天：至少前进一轮，即使当前还没到期也不会原地不动。
const d1 = nextOccurrence(daily, local(2026, 11, 22, 18), local(2026, 11, 22, 10))
check('每天提前完成也走到下一天', same(d1, 2026, 11, 23))

const d2 = nextOccurrence(daily, local(2026, 11, 20, 18), local(2026, 11, 22, 10))
check('每天错过两天只跳最近一次', same(d2, 2026, 11, 22, 18))

// 工作日：周五 → 周一。
const friday = local(2026, 11, 20, 18) // 2026-11-20 是周五
const w1 = nextOccurrence(workday, friday, local(2026, 11, 20, 19))
check('工作日跳过周末', same(w1, 2026, 11, 23), w1.toDateString())

// 每周一、三：周二 → 周三。
const tuesday = local(2026, 11, 24, 18)
const w2 = nextOccurrence(weekly, tuesday, local(2026, 11, 24, 19))
check('每周多选命中周三', same(w2, 2026, 11, 25), w2.toDateString())

// 每周一、三：周三完成后 → 下周一。
const wednesday = local(2026, 11, 25, 18)
const w3 = nextOccurrence(weekly, wednesday, local(2026, 11, 26, 9))
check('每周多选跳到下周一', same(w3, 2026, 11, 30), w3.toDateString())

// 每月 31 号：11 月 30 天 → 取 11 月最后一天（当天）。
const monthFrom = local(2026, 10, 31, 18)
const m1 = nextOccurrence(monthly, monthFrom, local(2026, 11, 1, 9))
check('每月 31 号遇小月取月末', same(m1, 2026, 11, 30), m1.toDateString())

// 跨年：12 月 → 次年 1 月。
const m2 = nextOccurrence(monthly, local(2026, 12, 31, 18), local(2026, 12, 31, 19))
check('每月跨年', same(m2, 2027, 1, 31), m2.toDateString())

// 闰年 2 月：2028-02-29 存在。
const leap = { type: 'monthly', weekdays: [], monthDay: 29 }
const m3 = nextOccurrence(leap, local(2028, 1, 29, 18), local(2028, 2, 1, 9))
check('闰年 2 月保留 29 号', same(m3, 2028, 2, 29), m3.toDateString())

// 不重复：原样返回。
const none = { type: 'none', weekdays: [], monthDay: null }
const from = local(2026, 11, 22, 18)
check('不重复不推进', nextOccurrence(none, from, local(2026, 11, 23)).getTime() === from.getTime())

check('重复文案：每周多选', repeatLabel(weekly) === '每周一、周三')
check('重复文案：每月', repeatLabel(monthly) === '每月 31 日')
check('重复文案：工作日', repeatLabel(workday) === '工作日')

if (failed > 0) {
  console.error(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
