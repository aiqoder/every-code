/**
 * 时间口径回归：客户端时间与服务器时间的 1 天跨度校验。
 *
 * 运行：node --experimental-strip-types tests/todo-time.test.mjs
 */
import { TODO_MAX_CLOCK_SKEW_MS, isClockSkewTooLarge, tzOffsetMinutes } from '../src/shared/todo.ts'

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

const server = new Date('2026-11-22T02:00:00.000Z')
const HOUR = 60 * 60 * 1000

function skew(hours) {
  return new Date(server.getTime() + hours * HOUR)
}

check('完全一致不算超限', isClockSkewTooLarge(server, server) === false)
check('快 23 小时不算超限', isClockSkewTooLarge(skew(23), server) === false)
check('慢 23 小时不算超限', isClockSkewTooLarge(skew(-23), server) === false)
check('刚好 24 小时不算超限', isClockSkewTooLarge(skew(24), server) === false)
check('超过 24 小时算超限', isClockSkewTooLarge(skew(25), server) === true)
check('慢超过 24 小时算超限', isClockSkewTooLarge(skew(-25), server) === true)
check('容差常量是 1 天', TODO_MAX_CLOCK_SKEW_MS === 24 * HOUR)

const offset = tzOffsetMinutes(new Date('2026-11-22T02:00:00.000Z'))
check('时区偏移是分钟整数', Number.isInteger(offset) && Math.abs(offset) <= 14 * 60, String(offset))

if (failed > 0) {
  console.error(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
