/**
 * 回归测试：复现「新增自定义模型后，对话框模型下拉刷不出来」的竞态。
 *
 * 场景：用户在设置弹窗保存模型 → createLlmModel 成功后触发 modelCatalogRevision 变更，
 * ChatView 的 watch 调用 refreshModels() 拉到新列表；但保存自定义模型会连续触发
 * 多次目录变更（建供应商 → 启用 → 建模型），并发发起多次拉取，慢的那次更晚回来
 * 会把新列表盖掉，下拉看起来像没刷新。
 *
 * 修复：每个消费者用组件内的 modelFetchSeq 只接受最后一次发起的结果。
 *
 * 运行：node tests/model-catalog-refresh-race.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('../src/renderer/src', import.meta.url).pathname

function fnBody(source, name) {
  const start = source.indexOf(`async function ${name}(`)
  assert.ok(start >= 0, `找不到 async function ${name}`)
  const next = source.indexOf('\nasync function ', start + 1)
  const watcher = source.indexOf('\nwatch(', start + 1)
  const end = [next, watcher].filter((i) => i >= 0).sort((a, b) => a - b)[0]
  return source.slice(start, end < 0 ? undefined : end)
}

const chatView = readFileSync(`${root}/views/chat/ChatView.vue`, 'utf8')
const schedule = readFileSync(`${root}/views/schedules/SchedulePanel.vue`, 'utf8')

const refresh = fnBody(chatView, 'refreshModels')

// refreshModels 发起拉取时取组件内序号，回来时校验，丢弃被更新的拉取盖掉的旧结果。
assert.match(refresh, /const seq = \+\+modelFetchSeq/, 'refreshModels 应取组件内拉取序号')
assert.match(refresh, /seq !== modelFetchSeq/, 'refreshModels 结果回来时应丢弃过期序号')
assert.match(chatView, /let modelFetchSeq = 0/, 'ChatView 应声明 modelFetchSeq')

// 任务页同理。
assert.match(schedule, /const seq = \+\+modelFetchSeq/, '任务页目录拉取应取组件内序号')
assert.match(schedule, /seq !== modelFetchSeq/, '任务页结果回来时应丢弃过期序号')
assert.match(schedule, /let modelFetchSeq = 0/, 'SchedulePanel 应声明 modelFetchSeq')

console.log('PASS  并发模型目录拉取只会采用最后一次的结果')
