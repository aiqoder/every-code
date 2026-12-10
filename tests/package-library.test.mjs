/**
 * 安装包目录直接作为能力来源。
 *
 * 运行：node --experimental-strip-types tests/package-library.test.mjs
 *
 * 没有注册表，能力中心扫描 packages/<id>/<版本>/ 就能列出包里的技能和工具；
 * 这些条目只读，不能单删，只能卸载或升级包。
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const home = mkdtempSync(join(tmpdir(), 'everycode-pkglib-'))
process.env.EVERYCODE_HOME = home
process.env.EVERYCODE_TEST_USERDATA = join(home, 'userdata')
process.env.EVERYCODE_TEST_HOME = home

const pkgDir = join(home, 'packages', 'demo', '1.0.0')
mkdirSync(join(pkgDir, 'skills', 'review'), { recursive: true })
mkdirSync(join(pkgDir, 'tools'), { recursive: true })
writeFileSync(join(pkgDir, 'manifest.yaml'), 'id: demo\nname: 演示\nversion: 1.0.0\n')
writeFileSync(
  join(pkgDir, 'skills', 'review', 'SKILL.md'),
  '---\nname: review\ndescription: 审查\n---\n'
)
writeFileSync(
  join(pkgDir, 'tools', 'probe.js'),
  "module.exports={name:'probe',description:'探针',parameters:[],async run(){return 'ok'}}"
)
writeFileSync(
  join(pkgDir, 'tools', 'pkgonly.js'),
  "module.exports={name:'pkgonly',description:'只在包里',parameters:[],async run(){return 'pkg'}}"
)
mkdirSync(join(home, 'tools'), { recursive: true })
writeFileSync(
  join(home, 'tools', 'own.js'),
  "module.exports={name:'own',description:'自建',parameters:[],async run(){return 'own'}}"
)

let failed = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}
function expectError(fn, keyword) {
  try {
    fn()
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    assert(text.includes(keyword), `错误信息应包含「${keyword}」，实际：${text}`)
    return
  }
  throw new Error('应当抛错但没有抛')
}

await withMainModules(
  {
    localTools: '/src/main/loop/local/tools.ts',
    localSkills: '/src/main/loop/local/skills.ts',
    jsTool: '/src/main/loop/tool/jsTool.ts',
    tools: '/src/main/loop/tool/index.ts'
  },
  async ({ localTools, localSkills, jsTool, tools }) => {
    await check('工具列表同时包含用户工具和包内工具', () => {
      const items = localTools.listLocalTools()
      const probe = items.find((item) => item.id === 'probe')
      const own = items.find((item) => item.id === 'own')
      assert(probe, '包内工具没列出来')
      assert(
        probe.name === 'probe' && probe.description === '探针',
        `${probe.name}/${probe.description}`
      )
      assert(probe.readonly === true && probe.packageId === 'demo', '包内工具应标记只读')
      assert(probe.path === join(pkgDir, 'tools', 'probe.js'), probe.path)
      assert(own && !own.readonly, '用户工具不应只读')
    })

    await check('技能列表同时包含用户技能和包内技能', () => {
      const items = localSkills.listLocalSkills()
      const review = items.find((item) => item.name === 'review')
      assert(review, '包内技能没列出来')
      assert(review.readonly === true && review.packageId === 'demo', '包内技能应标记只读')
      assert(review.path === join(pkgDir, 'skills', 'review'), review.path)
    })

    await check('用户目录同名条目优先，不出现重复', () => {
      writeFileSync(
        join(home, 'tools', 'probe.js'),
        "module.exports={name:'probe',description:'用户的探针',parameters:[],async run(){return 'u'}}"
      )
      const items = localTools.listLocalTools().filter((item) => item.id === 'probe')
      assert(items.length === 1, `出现了 ${items.length} 条 probe`)
      assert(items[0].readonly !== true, '应保留用户自己的那条')
    })

    await check('包内条目不能单独删除', () => {
      expectError(() => localTools.removeLocalTool('probe'), '来自安装包')
    })

    await check('包内技能不能单独删除', () => {
      expectError(() => localSkills.removeLocalSkill('review'), '来自安装包')
    })

    await check('包内工具可以被执行', () => {
      const tool = jsTool.loadJsToolAt(join(pkgDir, 'tools', 'probe.js'))
      assert(tool.name === 'probe', tool.name)
    })

    await check('没有 folder 的旧条目按名字也能找到包内工具', () => {
      const def = tools.resolveToolForFrame('pkgonly', {})
      assert(def && def.name === 'pkgonly', '按名字兜底没找到包内工具')
    })
  }
)

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
