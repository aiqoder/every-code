/**
 * 浮层裁切回归守卫。
 *
 * 运行：node tests/ui-popover-guard.test.mjs
 *
 * 背景：弹窗（UiDialog）的内容区是 overflow:auto 的滚动容器，在里面用
 * position:absolute 画下拉建议列表会被裁掉——「添加模型」时的模型名称建议列表
 * 被弹窗盖住就是这么来的。浮层必须走 components/ui/UiPopover.vue（Teleport 到 body
 * + fixed 定位），本测试防止回退到绝对定位写法。
 *
 * 确有必要在弹窗内使用绝对定位（例如贴角徽标、遮罩）时，在该片段附近加一行
 * <!-- allow-overlay --> 显式豁免。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('../src/renderer/src', import.meta.url).pathname
const EXEMPT = 'allow-overlay'
/** absolute 且带 z-index 的元素，实质上就是浮层，放在弹窗里必然被裁。 */
const OVERLAY = /\babsolute\b.*(z-\[|\bz-[\d]|\bzIndex\b)/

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

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) return walk(full)
    return entry.endsWith('.vue') ? [full] : []
  })
}

check('弹窗内不再出现绝对定位浮层', () => {
  const offenders = []
  for (const file of walk(ROOT)) {
    const source = readFileSync(file, 'utf8')
    if (!source.includes('<UiDialog')) continue
    source.split('\n').forEach((line, index) => {
      if (!OVERLAY.test(line)) return
      if (line.includes(EXEMPT)) return
      offenders.push(`${relative(ROOT, file)}:${index + 1}`)
    })
  }
  if (offenders.length) {
    throw new Error(`以下弹窗使用了 absolute 浮层，请改用 UiPopover：${offenders.join(', ')}`)
  }
})

check('浮层组件保持 Teleport + fixed 定位', () => {
  const source = readFileSync(join(ROOT, 'components/ui/UiPopover.vue'), 'utf8')
  if (!source.includes('<Teleport to="body">')) throw new Error('UiPopover 必须 Teleport 到 body')
  if (!source.includes('useAnchoredPop')) throw new Error('UiPopover 必须复用 useAnchoredPop 定位')
})

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
