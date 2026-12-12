/**
 * 模型目录刷新守卫。
 *
 * 运行：node tests/model-catalog-refresh.test.mjs
 *
 * 背景：设置弹窗里新增自定义供应商/模型后，聊天输入框的模型下拉要立刻能看到，
 * 不能等重进页面。聊天页与任务页的模型列表都是启动时拉的一份快照，
 * 所以写接口成功后必须调用 invalidateModelCatalog()，读侧订阅
 * modelCatalogRevision() 并重拉列表。本测试防止这条链路被改断。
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

/** 取一个导出函数的函数体（到下一个顶层 export 或文件末尾）。 */
function fnBody(text, name) {
  const start = text.indexOf(`export function ${name}(`)
  if (start < 0) throw new Error(`找不到 export function ${name}`)
  const next = text.indexOf('\nexport ', start + 1)
  return text.slice(start, next < 0 ? undefined : next)
}

check('写接口都会让模型目录失效', () => {
  const llm = source('api/llm.ts')
  const writers = [
    'createLlmProvider',
    'updateLlmProvider',
    'deleteLlmProvider',
    'createLlmModel',
    'updateLlmModel',
    'deleteLlmModel'
  ]
  const missing = writers.filter((name) => !fnBody(llm, name).includes('invalidateModelCatalog'))
  if (missing.length) throw new Error(`这些写接口没有通知模型目录变更：${missing.join(', ')}`)
})

check('启用/停用供应商会通知模型目录变更', () => {
  const body = fnBody(source('lib/providerEnabled.ts'), 'setProviderEnabled')
  if (!body.includes('invalidateModelCatalog')) {
    throw new Error('setProviderEnabled 没有通知模型目录变更')
  }
})

check('聊天页与任务页订阅模型目录版本号', () => {
  for (const file of ['views/chat/ChatView.vue', 'views/schedules/SchedulePanel.vue']) {
    const text = source(file)
    if (!text.includes('modelCatalogRevision()')) {
      throw new Error(`${file} 没有订阅 modelCatalogRevision()`)
    }
  }
})

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
