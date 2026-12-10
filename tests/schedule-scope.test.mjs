/**
 * 任务/运行记录按空间隔离的回归。
 *
 * 运行：node --experimental-strip-types tests/schedule-scope.test.mjs
 *
 * 只构造内存数据，不接触服务端或本机文件。
 */
import { scopeRuns, scopeTasks } from '../src/renderer/src/views/schedules/scope.ts'

let failed = 0

function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

function task(id, workspaceId) {
  return { id, workspaceId }
}

const tasks = [
  task('a-1', 1),
  task('a-2', 1),
  task('b-1', 2),
  task('legacy-zero', 0),
  task('legacy-missing', undefined)
]

check(
  '只保留当前空间任务',
  JSON.stringify(scopeTasks(tasks, 1).map((t) => t.id)) === '["a-1","a-2"]'
)
check(
  '不返回其他空间任务',
  scopeTasks(tasks, 2).every((t) => t.id === 'b-1')
)
check('0/undefined 旧任务不混入分组', !scopeTasks(tasks, 1).some((t) => t.id.startsWith('legacy')))
check('无有效作用域返回空列表', scopeTasks(tasks, undefined).length === 0)
check(
  '未分组（0）只返回未归属任务',
  JSON.stringify(scopeTasks(tasks, 0).map((t) => t.id)) === '["legacy-zero","legacy-missing"]'
)

const clientTasks = [
  { id: 'mine-zero', workspaceId: 0, clientId: 'client-a' },
  { id: 'other-zero', workspaceId: 0, clientId: 'client-b' },
  { id: 'mine-group', workspaceId: 1, clientId: 'client-b' }
]
check(
  '未分组按 clientId 只取本机任务',
  JSON.stringify(scopeTasks(clientTasks, 0, 'client-a').map((t) => t.id)) === '["mine-zero"]'
)
check(
  '分组任务不看 clientId',
  JSON.stringify(scopeTasks(clientTasks, 1, 'client-a').map((t) => t.id)) === '["mine-group"]'
)

const runs = [
  { id: 'r-a1', taskId: 'a-1' },
  { id: 'r-b1', taskId: 'b-1' },
  { id: 'r-orphan', taskId: 'gone' }
]

const scopedA = scopeTasks(tasks, 1)
check(
  '运行记录只保留可见任务的',
  JSON.stringify(scopeRuns(runs, scopedA).map((r) => r.id)) === '["r-a1"]'
)
check(
  '没有外空间任务时孤立 run 也不会漏出',
  JSON.stringify(scopeRuns([{ id: 'r-orphan', taskId: 'gone' }], scopedA).map((r) => r.id)) === '[]'
)
check('可见任务为空时运行记录为空', scopeRuns(runs, []).length === 0)

const scopedB = scopeTasks(tasks, 2)
check(
  '空间 2 只看到自己的运行记录',
  JSON.stringify(scopeRuns(runs, scopedB).map((r) => r.id)) === '["r-b1"]'
)

check('无有效空间时运行记录全空', scopeRuns(runs, scopeTasks(tasks, undefined)).length === 0)

if (failed > 0) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
