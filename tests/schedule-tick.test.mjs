/**
 * runner tick 编排回归：缓存过时、未知运行、身份切换。
 *
 * 运行：node --experimental-strip-types tests/schedule-tick.test.mjs
 *
 * 只构造内存数据，不启动服务端。
 */
import { runTickStep } from '../src/renderer/src/views/schedules/tick.ts'
import { resolveTicks } from '../src/shared/schedule.ts'

// 和 runner 一样复用 shared 的对齐逻辑，避免测试与实现各写一份。
const matchTicks = resolveTicks

let failed = 0
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function task(id, prompt) {
  return { id, prompt }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function run(id, taskId) {
  return { id, taskId }
}

const oldTasks = [task('t1', '旧提示词')]
const newTasks = [task('t1', '新提示词'), task('t2', '刚建的')]

// 场景一：本地缓存非空且提示词已过时；服务端领取 t1 的运行。
// tick 前必须强制刷新，执行时用最新提示词。
let latestRefreshes = 0
const latestCalls = []
const latest = await runTickStep({
  alive: () => true,
  refresh: async () => {
    latestRefreshes += 1
    return newTasks
  },
  tick: async (tasks) => {
    latestCalls.push(tasks)
    return matchTicks([run('r1', 't1')], tasks)
  },
  endUnknown: async () => {
    throw new Error('不应结束可对齐的运行')
  }
})
check('tick 前必定刷新任务', latestRefreshes === 1)
check(
  'tick 使用刷新后的列表而不是旧缓存',
  latestCalls[0] === newTasks && latestCalls[0] !== oldTasks
)
check(
  '编辑后的任务用最新 prompt 执行',
  latest.fires[0]?.task.prompt === '新提示词',
  latest.fires[0]?.task.prompt
)

// 场景二：服务端已经领取了本地没见过的 t2（其他设备刚建/保存与 claim 竞态）。
// 刷新后补上 t2，执行它的最新 prompt，而不是静默丢弃留在 running。
let raceRefreshes = 0
const race = await runTickStep({
  alive: () => true,
  refresh: async () => {
    raceRefreshes += 1
    // 第一次返回尚未包含 t2 的旧缓存，模拟 claim 早于本地刷新；
    // 第二次是 tick 发现未知运行后的补齐刷新。
    return raceRefreshes === 1 ? oldTasks : newTasks
  },
  tick: async (tasks) => matchTicks([run('r1', 't1'), run('r2', 't2')], tasks),
  alignMissing: async (missing) => {
    raceRefreshes += 1
    return matchTicks(missing, newTasks)
  },
  endUnknown: async () => {
    throw new Error('刷新后能对齐，不应结束运行')
  }
})
check('未知运行触发一次补齐刷新', raceRefreshes === 2, String(raceRefreshes))
check(
  '未知运行刷新后执行最新 prompt',
  race.fires.find((item) => item.run.id === 'r2')?.task.prompt === '刚建的',
  JSON.stringify(race.fires.map((item) => [item.run.id, item.task.prompt]))
)
check('没有误结束运行', race.ended === 0 && !race.aborted)

// 刷新后仍找不到任务：必须结束成失败，不能留 running。
const ended = []
const missingResult = await runTickStep({
  alive: () => true,
  refresh: async () => oldTasks,
  tick: async (tasks) => matchTicks([run('r-gone', 'deleted')], tasks),
  alignMissing: async (missing) => matchTicks(missing, oldTasks),
  endUnknown: async (item) => {
    ended.push(item.id)
  }
})
check(
  '未知运行刷新后仍找不到则结束',
  ended.join(',') === 'r-gone' && missingResult.ended === 1,
  ended.join(',')
)
check('结束的运行不再出现在待执行里', missingResult.fires.length === 0)

// 第一次 refresh 就换账号：不应继续 tick，也不应写任何结束。
let ticked = false
let endedAfterSwitch = 0
let alive = true
const aborted = await runTickStep({
  alive: () => alive,
  refresh: async () => {
    alive = false
    return oldTasks
  },
  tick: async (tasks) => {
    ticked = true
    return matchTicks([], tasks)
  },
  alignMissing: async (missing) => matchTicks(missing, oldTasks),
  endUnknown: async () => {
    endedAfterSwitch += 1
  }
})
check('换账号后不再 tick', !ticked && aborted.aborted)
check('换账号后不结束运行', endedAfterSwitch === 0)

// tick 后换账号：结果整体丢弃。
let tick2 = 0
let alive2 = true
const abortedAfterTick = await runTickStep({
  alive: () => alive2,
  refresh: async () => oldTasks,
  tick: async (tasks) => {
    tick2 += 1
    alive2 = false
    return matchTicks([run('r1', 't1')], tasks)
  },
  alignMissing: async (missing) => matchTicks(missing, oldTasks),
  endUnknown: async () => undefined
})
check(
  'tick 期间换账号则丢弃结果',
  tick2 === 1 && abortedAfterTick.aborted && abortedAfterTick.fires.length === 0
)

// 正常情况：刷新一次即可，不额外请求。
let normalRefreshes = 0
await runTickStep({
  alive: () => true,
  refresh: async () => {
    normalRefreshes += 1
    return newTasks
  },
  tick: async (tasks) => matchTicks([run('r1', 't1')], tasks),
  alignMissing: async (missing) => {
    normalRefreshes += 1
    return matchTicks(missing, newTasks)
  },
  endUnknown: async () => undefined
})
check('没有未知运行时不重复刷新', normalRefreshes === 1, String(normalRefreshes))

if (failed > 0) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
