/**
 * 删除模型失败的提示与自愈。
 *
 * 运行：node tests/model-delete-feedback.test.mjs
 *
 * 背景：服务端失败信封是 { code: 1, msg: "删除大模型失败", sysMsg: "模型不存在" }，
 * SDK 抛出的 message 只取 msg，界面直接展示就变成一句看不出原因的话。更糟的是
 * 删除失败后列表不重拉，服务端已经没了的模型会一直挂在「可用模型列表」里，
 * 点删除只会反复弹这句提示。本测试守住：错误要带上 sysMsg、已经不存在按成功处理、
 * 删完无论成败都重拉列表。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('../src/renderer/src', import.meta.url).pathname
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

function source(rel) {
  return readFileSync(join(ROOT, rel), 'utf8')
}

function fnBody(text, name) {
  const start = text.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`找不到 function ${name}`)
  const next = text.indexOf('\nfunction ', start + 1)
  return text.slice(start, next < 0 ? undefined : next)
}

const helper = source('lib/apiError.ts')

check('apiErrorText 会把 sysMsg 拼进提示', () => {
  const body = fnBody(helper, 'apiErrorText')
  if (!body.includes('errorDetail')) throw new Error('apiErrorText 没有读取 sysMsg')
  if (!body.includes('${message}：${detail}')) throw new Error('apiErrorText 没有把 sysMsg 拼到提示后面')
})

check('errorDetail 只认 ChengziApiError 的 sysMsg', () => {
  const body = fnBody(helper, 'errorDetail')
  if (!body.includes('ChengziApiError')) throw new Error('errorDetail 没有按 ChengziApiError 取 sysMsg')
})

check('isGoneError 能识别「不存在」', () => {
  const body = fnBody(helper, 'isGoneError')
  if (!body.includes('不存在')) throw new Error('isGoneError 没有匹配「不存在」')
})

check('删除模型：已经不存在时不报错，且无论成败都重拉列表', () => {
  const panel = source('views/settings/ModelsPanel.vue')
  const body = fnBody(panel, 'removeModel')
  if (!body.includes('isGoneError')) throw new Error('removeModel 没有区分「已经被删掉」的情况')
  if (!body.includes('apiErrorText')) throw new Error('removeModel 的错误提示没有带真实原因')
  if (!body.includes('await load()')) throw new Error('removeModel 失败后没有重拉列表')
})

check('删除供应商：同样区分不存在并重拉列表', () => {
  const panel = source('views/settings/ModelsPanel.vue')
  const body = fnBody(panel, 'removeProvider')
  if (!body.includes('isGoneError') || !body.includes('await load()')) {
    throw new Error('removeProvider 没有走同一套失败处理')
  }
})

check('模型新增/编辑弹窗也展示真实原因', () => {
  const dialog = source('views/settings/components/ModelConfigDialog.vue')
  if (!dialog.includes('apiErrorText')) throw new Error('ModelConfigDialog 还在直接显示 e.message')
})

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
