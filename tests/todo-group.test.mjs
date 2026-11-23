/**
 * 待办分组与展示回归。
 *
 * 运行：node --experimental-strip-types tests/todo-group.test.mjs
 */
import {
  todoTitleFromNote,
  countTodos,
  formatDue,
  formatDueAbsolute,
  groupTodos,
  normalizeTodo,
  todoPrompt
} from '../src/shared/todo.ts'

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

function item(id, dueAt, done = false, extra = {}) {
  return {
    id,
    note: `任务 ${id}`,
    done,
    doneAt: done ? dueAt : null,
    dueAt,
    remindBefore: 30,
    repeat: { type: 'none', weekdays: [], monthDay: null },
    lastDoneAt: null,
    priority: 'normal',
    workspace: '',
    refs: [],
    sentAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...extra
  }
}

function at(hours, minutes = 0, dayOffset = 0) {
  const now = new Date(2026, 10, 22, hours, minutes, 0, 0) // 2026-11-22 本机时间
  now.setDate(now.getDate() + dayOffset)
  return now
}

const now = at(10, 0)
const overdue = item('o', at(9, 0).toISOString())
const today = item('t', at(18, 0).toISOString())
const tomorrow = item('m', at(9, 0, 1).toISOString())
const week = item('w', at(9, 0, 5).toISOString())
const later = item('l', at(9, 0, 30).toISOString())
const noDue = item('n', null)
const done = item('d', at(18, 0).toISOString(), true)

const groups = groupTodos([later, done, today, noDue, week, overdue, tomorrow], now)
const pick = (key) => groups.find((group) => group.key === key)

check('逾期最先分组', pick('overdue').items.length === 1 && pick('overdue').items[0].id === 'o')
check(
  '今天 / 明天 / 本周 / 以后 各自归档',
  pick('today').items[0].id === 't' &&
    pick('tomorrow').items[0].id === 'm' &&
    pick('week').items[0].id === 'w' &&
    pick('later').items[0].id === 'l'
)
check('无截止单独一组', pick('noDue').items[0].id === 'n')
check('已完成默认归到 completed', pick('completed').items[0].id === 'd')
check(
  '已完成不进逾期',
  pick('overdue').items.every((row) => !row.done)
)

const counts = countTodos([overdue, today, tomorrow, done], now)
check('角标只数逾期与今日到期', counts.overdue === 1 && counts.today === 1, JSON.stringify(counts))

check('今天文案带时刻', formatDue(at(18, 0).toISOString(), now) === '今天 18:00')
check('逾期文案按天', formatDue(at(9, 0, -2).toISOString(), now).startsWith('逾期 2 天'))
check('跨年文案带年份', formatDue('2027-03-01T02:00:00.000Z', now).includes('2027'))
check('绝对时间可读', formatDueAbsolute(at(18, 0).toISOString()).includes('18:00'))

const promptItem = item('p', at(18, 0).toISOString(), false, {
  note: '修复登录超时\n线下复现步骤见下',
  refs: [{ rel: 'src/auth/token.ts', line: 42 }],
  repeat: { type: 'daily', weekdays: [], monthDay: null }
})
const prompt = todoPrompt(promptItem, now)
check('去处理文本以正文开头', prompt.startsWith('修复登录超时'))
check('正文只出现一次', prompt.split('修复登录超时').length === 2)
check('不再输出待办/备注标签', !prompt.includes('待办：') && !prompt.includes('备注：'))
check('去处理文本含截止', prompt.includes('截止：'))
check('去处理文本含关联文件', prompt.includes('src/auth/token.ts:42'))
check('去处理文本含重复', prompt.includes('重复：每天'))

const raw = normalizeTodo({
  todo_id: 'todo_snake',
  note: '来自服务端',
  remind_before: 15,
  due_at: '2026-11-22T10:00:00.000Z',
  repeat_type: 3,
  repeat_weekdays: [1, 3],
  refs: [{ rel: 'a.ts', line: 3 }]
})
check('服务端 snake_case 可归一', !!raw && raw.id === 'todo_snake' && raw.remindBefore === 15)
check('重复规则归一', raw.repeat.type === 'weekly' && raw.repeat.weekdays.length === 2)
check('非法条目返回 null', normalizeTodo({ note: '没有 id' }) === null)
check('老数据 title 兜底为正文', normalizeTodo({ id: 'todo_legacy', title: '历史标题' }).note === '历史标题')

check('正文首行生成短标签', todoTitleFromNote('# 登录超时\n- 等待 30 秒') === '登录超时')
check('去掉列表符号', todoTitleFromNote('- 修复构建') === '修复构建')
check('跳过空行', todoTitleFromNote('\n\n  2. 对齐表头\n下一行') === '对齐表头')
check('空正文兜底', todoTitleFromNote('   ') === '未命名待办')

if (failed > 0) {
  console.error(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
