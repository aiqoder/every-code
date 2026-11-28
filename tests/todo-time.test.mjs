/**
 * 时间口径回归：客户端时间与服务器时间的 1 天跨度校验。
 *
 * 运行：node --experimental-strip-types tests/todo-time.test.mjs
 */
import {
  TODO_MAX_CLOCK_SKEW_MS,
  fromTodoLocalInput,
  isClockSkewTooLarge,
  toTodoLocalInput,
  tzOffsetMinutes
} from '../src/shared/todo.ts'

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

/**
 * 截止时间输入框（原生 datetime-local）的本地墙钟换算。
 * 界面只碰本地串，落库只碰 ISO，两个方向都必须无损。
 */
check('无截止时输入框为空串', toTodoLocalInput(null) === '')
check('空串不是合法输入框值', fromTodoLocalInput('') === null)
check('随机文本不是合法输入框值', fromTodoLocalInput('明天下午') === null)
check('日期不存在（2 月 30 日）被拒绝', fromTodoLocalInput('2026-02-30T18:00') === null)
check('只有日期没有时分被拒绝', fromTodoLocalInput('2026-11-30') === null)

const local = '2026-11-30T18:05'
const iso = fromTodoLocalInput(local)
check('合法输入框值转成 ISO', typeof iso === 'string' && !Number.isNaN(new Date(iso).getTime()), String(iso))
check('ISO 回读的本地墙钟与输入一致', toTodoLocalInput(iso) === local, toTodoLocalInput(iso))

const withSeconds = fromTodoLocalInput('2026-11-30T18:05:30')
check('带秒的输入框值也能解析', toTodoLocalInput(withSeconds) === local)

check('带尾随空格的输入框值被接受', fromTodoLocalInput(' 2026-11-30T18:05 ') === iso)

if (failed > 0) {
  console.error(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
