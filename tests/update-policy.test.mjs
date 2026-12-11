/**
 * 自动更新策略回归：8–20 点时间窗、跨天排程、按延迟排序线路。
 *
 * 运行：node --experimental-strip-types tests/update-policy.test.mjs
 */
import {
  AUTO_UPDATE_END_HOUR,
  AUTO_UPDATE_START_HOUR,
  isAutoUpdateWindow,
  msUntilNextWindow,
  orderFeedsByLatency
} from '../src/shared/updatePolicy.ts'

let failed = 0

function check(name, fn) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${label}: 期望 ${b}，实际 ${a}`)
}

function at(hour, minute = 0, day = 15) {
  return new Date(2026, 0, day, hour, minute, 0, 0)
}

check('08:00 是窗口起点，包含在内', () => {
  eq(isAutoUpdateWindow(at(8, 0)), true, '08:00')
  eq(isAutoUpdateWindow(at(8, 59)), true, '08:59')
})

check('20:00 已经不在窗口内（左闭右开）', () => {
  eq(isAutoUpdateWindow(at(19, 59)), true, '19:59')
  eq(isAutoUpdateWindow(at(20, 0)), false, '20:00')
  eq(isAutoUpdateWindow(at(23, 30)), false, '23:30')
})

check('凌晨与清晨不在窗口内', () => {
  eq(isAutoUpdateWindow(at(0, 0)), false, '00:00')
  eq(isAutoUpdateWindow(at(7, 59)), false, '07:59')
})

check('窗口内排下一次是明天 08:00', () => {
  const now = at(10, 0)
  const ms = msUntilNextWindow(now)
  eq(new Date(now.getTime() + ms).getHours(), AUTO_UPDATE_START_HOUR, '时')
  eq(new Date(now.getTime() + ms).getDate(), 16, '日')
})

check('19:59 排到当天 20 点之后的下一个 08:00（次日）', () => {
  const now = at(19, 59)
  const ms = msUntilNextWindow(now)
  const next = new Date(now.getTime() + ms)
  eq(next.getDate(), 16, '日')
  eq(next.getHours(), AUTO_UPDATE_START_HOUR, '时')
})

check('清晨 08 点前排到当天 08:00', () => {
  const now = at(3, 0)
  const ms = msUntilNextWindow(now)
  const next = new Date(now.getTime() + ms)
  eq(next.getDate(), now.getDate(), '同一天')
  eq(next.getHours(), AUTO_UPDATE_START_HOUR, '时')
  eq(next.getMinutes(), 0, '分')
  if (AUTO_UPDATE_END_HOUR !== 20) throw new Error('结束小时应为 20')
})

check('延迟排序：快的在前，缺失的剔除', () => {
  const feeds = ['a', 'b', 'c', 'd']
  const latency = new Map([
    ['a', 500],
    ['b', 120],
    ['c', 300]
  ])
  eq(orderFeedsByLatency(feeds, latency), ['b', 'c', 'a'], '顺序')
})

check('延迟相同保持原顺序（直连同延迟时仍靠前）', () => {
  const feeds = ['direct', 'mirror']
  const latency = new Map([
    ['direct', 400],
    ['mirror', 400]
  ])
  eq(orderFeedsByLatency(feeds, latency), ['direct', 'mirror'], '稳定排序')
})

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
