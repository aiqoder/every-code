/**
 * 提醒时刻与数据归一回归。
 *
 * 运行：node --experimental-strip-types tests/todo-remind.test.mjs
 */
import { remindAtOf, normalizeTodo, isOverdue, EMPTY_REPEAT } from '../src/shared/todo.ts'

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

function item(extra = {}) {
  return {
    id: 'todo_1',
    note: '提醒测试',
    done: false,
    doneAt: null,
    dueAt: '2026-11-22T10:00:00.000Z',
    remindBefore: 30,
    repeat: { ...EMPTY_REPEAT, weekdays: [] },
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

const due = new Date('2026-11-22T10:00:00.000Z')
const remind = remindAtOf(item())
check(
  '提前 30 分钟算出提醒时刻',
  remind instanceof Date && remind.getTime() === due.getTime() - 30 * 60_000
)

check(
  '提前 1 天',
  remindAtOf(item({ remindBefore: 1440 })).getTime() === due.getTime() - 24 * 60 * 60_000
)
check('准时 = 到期时刻', remindAtOf(item({ remindBefore: 0 })).getTime() === due.getTime())
check('不提醒返回 null', remindAtOf(item({ remindBefore: -1 })) === null)
check('无截止返回 null', remindAtOf(item({ dueAt: null })) === null)
check('坏时间返回 null', remindAtOf(item({ dueAt: 'not-a-date' })) === null)

check('逾期判定：过去未完成', isOverdue(item({ dueAt: '2026-11-21T10:00:00.000Z' }), due) === true)
check(
  '逾期判定：已完成不算',
  isOverdue(item({ dueAt: '2026-11-21T10:00:00.000Z', done: true }), due) === false
)
check('逾期判定：未来不算', isOverdue(item({ dueAt: '2026-11-23T10:00:00.000Z' }), due) === false)

const raw = normalizeTodo({
  id: 'todo_2',
  note: '脏数据',
  remind_before: 'abc',
  due_at: '',
  repeat_type: 9,
  priority: 'urgent',
  refs: 'not-array'
})
check('非法 remindBefore 回默认 30', raw.remindBefore === 30)
check('空 dueAt → null', raw.dueAt === null)
check('非法 repeat_type → none', raw.repeat.type === 'none')
check('非法 priority → normal', raw.priority === 'normal')
check('非法 refs → 空数组', Array.isArray(raw.refs) && raw.refs.length === 0)

if (failed > 0) {
  console.error(`\n${failed} 个用例失败`)
  process.exit(1)
}
console.log('\n全部通过')
