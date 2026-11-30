/**
 * 图标组件守卫。
 *
 * 运行：node tests/icon-components.test.mjs
 *
 * 两件事：
 * 1. 业务组件里不允许再出现内联 <svg>——图标统一放到 components/icons 下，
 *    这样形状只有一份，复用和改版都只改一处。新增图标请加组件，不要贴回模板。
 * 2. components/icons/markup.ts 里给 v-html 用的原始标记（markdown 代码块复制按钮）
 *    必须和对应的 .vue 组件画的是同一个形状，避免两边各改一半。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const RENDERER = new URL('../src/renderer/src', import.meta.url).pathname
const ICONS = join(RENDERER, 'components/icons')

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

function walk(dir, ext = ['.vue', '.ts']) {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return walk(full, ext)
    return ext.some((e) => entry.endsWith(e)) ? [full] : []
  })
}

/** 抽出所有 <svg>…</svg> 片段。 */
function svgBlocks(text) {
  const out = []
  let i = 0
  while (true) {
    const start = text.indexOf('<svg', i)
    if (start < 0) break
    const end = text.indexOf('</svg>', start)
    if (end < 0) break
    out.push(text.slice(start, end + 6))
    i = end + 6
  }
  return out
}

/** 抽出 path 的 d 属性，忽略空白差异。 */
function pathData(svg) {
  return [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)]
    .map((m) => m[1].replace(/\s+/g, ' ').trim())
    .join('|')
}

// ---- 1. 业务组件里不应再有内联 svg ----
check('业务组件不内联 <svg>', () => {
  const offenders = []
  for (const file of walk(RENDERER)) {
    // 图标组件自己就是画 svg 的地方；markup.ts 是给 v-html 用的字符串
    if (file.startsWith(ICONS)) continue
    const count = svgBlocks(readFileSync(file, 'utf8')).length
    if (count) offenders.push(`${file.replace(RENDERER + '/', '')} ×${count}`)
  }
  if (offenders.length) {
    throw new Error(
      `这些文件还在内联 svg，请改用 components/icons 下的组件：\n  ${offenders.join('\n  ')}`
    )
  }
})

// ---- 2. markup.ts 与组件对齐 ----
check('markup.ts 与组件图形一致', () => {
  const markup = readFileSync(join(ICONS, 'markup.ts'), 'utf8')
  const re = /\/\*\*([\s\S]*?)\*\/\s*export const (\w+) =([\s\S]*?)(?=\n\/\*\*|\n*$)/g
  const entries = [...markup.matchAll(re)]
  if (!entries.length) throw new Error('markup.ts 里没有找到导出项')
  for (const [, doc, name, body] of entries) {
    const literal = [...body.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]).join('')
    const svg = svgBlocks(literal)[0]
    if (!svg) throw new Error(`${name} 不是完整的 svg 字符串`)
    const ref = doc.match(/对应\s+(\w+)\.vue/)
    if (!ref) throw new Error(`${name} 的注释里没写对应哪个 .vue 组件（写成「对应 XxxIcon.vue」）`)
    const compSvg = svgBlocks(readFileSync(join(ICONS, ref[1] + '.vue'), 'utf8'))[0]
    if (!compSvg) throw new Error(`${ref[1]}.vue 里没有找到 svg`)
    if (pathData(svg) !== pathData(compSvg)) {
      throw new Error(`${name} 与 ${ref[1]}.vue 的路径数据不一致，改一边要同步另一边`)
    }
  }
})

process.exit(failed ? 1 : 0)
