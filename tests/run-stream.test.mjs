/**
 * 定时任务流式收尾回归：服务端不会为 idle 断开连接，客户端必须自己结束订阅。
 *
 * 运行：node --experimental-strip-types tests/run-stream.test.mjs
 *
 * 只构造内存数据，不启动服务端。
 */
import { waitForRunEnd } from '../src/renderer/src/api/runStream.ts'

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${detail}` : ''}`)
}

/** 卡住的测试要报失败，而不是一直挂着。 */
function withTimeout(promise, ms = 3000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('超时未结算')), ms))
  ])
}

/**
 * 模拟服务端常驻连接：onFrame 推送事件，但 Promise 只在客户端 abort 时结束。
 * 这正是 idle 之后连接不断开的真实行为。
 */
function liveStream(script, state = {}) {
  return (opts) =>
    new Promise((_, reject) => {
      state.lastCursor = opts.after
      const abort = () => {
        state.aborted = true
        reject(new DOMException('aborted', 'AbortError'))
      }
      if (opts.signal.aborted) return abort()
      opts.signal.addEventListener('abort', abort, { once: true })
      script(opts.onFrame)
    })
}

// 场景一：正常一轮 —— 文本、run_finished、idle，连接保持不关。
{
  const state = {}
  const events = []
  const frame = (type, seq, extra = {}) => ({ type, runId: 'run-1', seq, ...extra })
  const subscribe = liveStream((onFrame) => {
    onFrame(frame('text_delta', 1, { text: '定时任务' }))
    onFrame(frame('text_delta', 2, { text: '自检成功。' }))
    onFrame(frame('run_finished', 3))
    onFrame(frame('idle', 0))
  }, state)
  let error = ''
  try {
    await withTimeout(
      waitForRunEnd('run-1', subscribe, new AbortController().signal, (e) => events.push(e))
    )
  } catch (err) {
    error = err.message
  }
  check('idle 后主动断开并结算', !error, error)
  check('断开的正是本次订阅', state.aborted === true)
  check('文本增量按顺序回传', events.map((e) => e.text).join('') === '定时任务自检成功。')
}

// 场景二：先来 idle 再来 run_finished —— 不能提前结算，等齐后仍要结算。
{
  const state = {}
  let finishedSent = false
  let settledAfterFinish = null
  const frame = (type, seq) => ({ type, runId: 'run-1', seq })
  const subscribe = liveStream((onFrame) => {
    onFrame(frame('text_delta', 1))
    onFrame(frame('idle', 0))
    setTimeout(() => {
      finishedSent = true
      onFrame(frame('run_finished', 2))
      onFrame(frame('idle', 0))
    }, 50)
  }, state)
  let error = ''
  try {
    await withTimeout(
      waitForRunEnd('run-1', subscribe, new AbortController().signal, () => {})
    ).then(() => {
      settledAfterFinish = finishedSent
    })
  } catch (err) {
    error = err.message
  }
  check('缺 run_finished 的 idle 不结算', settledAfterFinish === true, String(settledAfterFinish))
  check('补齐后正常结算', !error, error)
}

// 场景三：同一连接上有别的运行，不能把别人的事件算成本轮。
{
  const state = {}
  const seen = []
  const subscribe = liveStream((onFrame) => {
    onFrame({ type: 'text_delta', runId: 'run-other', seq: 1, text: '别人的' })
    onFrame({ type: 'text_delta', runId: 'run-1', seq: 1, text: '自己的' })
    onFrame({ type: 'run_finished', runId: 'run-1', seq: 2 })
    onFrame({ type: 'idle', seq: 0 })
  }, state)
  let error = ''
  try {
    await withTimeout(
      waitForRunEnd('run-1', subscribe, new AbortController().signal, (e) => seen.push(e.text))
    )
  } catch (err) {
    error = err.message
  }
  check('忽略其他运行的事件', seen.join('') === '自己的', seen.join(''))
  check('本轮仍能正常结算', !error, error)
}

// 场景四：断线重连要带游标，重连后仍能结算。
{
  let calls = 0
  const cursors = []
  const subscribe = (opts) => {
    calls += 1
    cursors.push(opts.after)
    if (calls === 1) {
      // 先推一条事件再断线，下一轮才有游标可续。
      opts.onFrame({ type: 'text_delta', runId: 'run-1', seq: 1, text: '前半段' })
      return Promise.reject(new Error('断线'))
    }
    return liveStream((onFrame) => {
      onFrame({ type: 'text_delta', runId: 'run-1', seq: 2, text: '续传' })
      onFrame({ type: 'run_finished', runId: 'run-1', seq: 3 })
      onFrame({ type: 'idle', seq: 0 })
    })(opts)
  }
  let error = ''
  try {
    await withTimeout(waitForRunEnd('run-1', subscribe, new AbortController().signal, () => {}))
  } catch (err) {
    error = err.message
  }
  check('断线后重连', calls === 2, `calls=${calls}`)
  check('重连带上次游标', cursors[1] === 'run-1:1', String(cursors[1]))
  check('重连后正常结算', !error, error)
}

// 场景五：用户中止 —— 抛 AbortError，且订阅被断掉。
{
  const state = {}
  const controller = new AbortController()
  const subscribe = liveStream(() => {}, state)
  const task = waitForRunEnd('run-1', subscribe, controller.signal, () => {})
  controller.abort()
  let name = ''
  try {
    await withTimeout(task)
  } catch (err) {
    name = err.name
  }
  check('中止时抛 AbortError', name === 'AbortError', name)
  check('中止时断开订阅', state.aborted === true)
}

// 场景六：run_stopped 也视为本轮结束，收到 idle 后结算（停止不应卡住）。
{
  const state = {}
  const subscribe = liveStream((onFrame) => {
    onFrame({ type: 'run_stopped', runId: 'run-1', seq: 1 })
    onFrame({ type: 'idle', seq: 0 })
  }, state)
  let name = ''
  try {
    await withTimeout(waitForRunEnd('run-1', subscribe, new AbortController().signal, () => {}))
  } catch (err) {
    name = err.name
  }
  check('被停止的运行按停止结算', name === 'AbortError', name || '未抛错')
}

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
process.exit(failed ? 1 : 0)
