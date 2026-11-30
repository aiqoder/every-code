/**
 * 工具版本（tool version）契约 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/tool-version.test.mjs
 *
 * 规则：
 * 1. 每个工具只有一个版本字段：内置工具写在注册表里，用户/插件工具写在 .js 的 version 上，
 *    缺省按 1.0.0 注册；
 * 2. 设置页的工具目录（listToolCatalog）带上这个版本，供设置页展示；
 *    注意 client_inventory 不再上报版本，见 tests/client-inventory.test.mjs；
 * 3. 服务端调用时随帧下发 toolVersion，本机没有同版本实现就拒绝执行，不静默跑旧实现；
 * 4. 旧服务端不带版本时保持兼容，照常执行。
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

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

const versionPattern = /^\d+(\.\d+){0,2}$/
const root = await mkdtemp(join(tmpdir(), 'everycode-toolver-'))
const home = join(root, 'home')
const workspace = join(root, 'workspace')
process.env.EVERYCODE_HOME = home
process.env.EVERYCODE_CHANNEL = 'dev'

await mkdir(join(home, 'capabilities', 'tools'), { recursive: true })
await mkdir(workspace, { recursive: true })
await writeFile(join(workspace, 'hello.txt'), '你好\n', 'utf8')
await writeFile(
  join(home, 'capabilities', 'tools', 'echo_v2.js'),
  `module.exports = {
  name: 'echo_v2',
  version: '2.1.0',
  description: '回显文本',
  parameters: [{ name: 'text', type: 'string', description: '文本', required: true }],
  run: async (args) => String(args.text ?? '')
}
`,
  'utf8'
)
await writeFile(
  join(home, 'capabilities', 'tools', 'bad_version.js'),
  `module.exports = {
  name: 'bad_version',
  version: 'v1',
  description: '版本写法不合法',
  run: async () => 'x'
}
`,
  'utf8'
)

await withMainModules(
  {
    tool: '/src/main/loop/tool/index.ts',
    builtin: '/src/main/loop/tool/builtin/index.ts',
    jsTool: '/src/main/loop/tool/jsTool.ts'
  },
  async ({ tool, builtin, jsTool }) => {
    await check('内置工具全部声明合法版本', () => {
      assert(builtin.builtinTools.length > 0, '内置工具不能为空')
      for (const item of builtin.builtinTools) {
        assert(versionPattern.test(item.version), `${item.name} 的版本不合法: ${item.version}`)
      }
    })

    await check('本机工具目录带 toolVersion', () => {
      const catalog = tool.listToolCatalog()
      const read = catalog.find((item) => item.name === 'read')
      assert(read, '目录里应有 read')
      assert(read.toolVersion === '1.0.0', `read 版本实际 ${read.toolVersion}`)
      const echo = catalog.find((item) => item.name === 'echo_v2')
      assert(echo && echo.toolVersion === '2.1.0', `echo_v2 版本实际 ${echo?.toolVersion}`)
    })

    await check('用户工具显式版本能读出', () => {
      const parsed = jsTool.describeToolFile(join(home, 'capabilities', 'tools', 'echo_v2.js'))
      assert(parsed.toolVersion === '2.1.0', `实际 ${parsed.toolVersion}`)
    })

    await check('版本一致时正常执行', async () => {
      const text = await tool.runTool(
        'read',
        { path: 'hello.txt' },
        { workspace, toolVersion: '1.0.0' }
      )
      assert(text.includes('你好'), `实际 ${text}`)
    })

    await check('版本不一致时拒绝执行', async () => {
      let message = ''
      try {
        await tool.runTool('read', { path: 'hello.txt' }, { workspace, toolVersion: '2.0.0' })
      } catch (err) {
        message = err instanceof Error ? err.message : String(err)
      }
      assert(message.includes('工具版本不匹配'), `实际错误: ${message}`)
    })

    await check('旧服务端不带版本时保持兼容', async () => {
      const text = await tool.runTool('read', { path: 'hello.txt' }, { workspace })
      assert(text.includes('你好'), `实际 ${text}`)
    })

    await check('用户工具按自己的版本接受调用', async () => {
      const text = await tool.runTool(
        'echo_v2',
        { text: 'ok' },
        { workspace, toolVersion: '2.1.0' }
      )
      assert(text === 'ok', `实际 ${text}`)
    })

    await check('用户工具版本对不上时同样拒绝', async () => {
      let message = ''
      try {
        await tool.runTool('echo_v2', { text: 'ok' }, { workspace, toolVersion: '1.0.0' })
      } catch (err) {
        message = err instanceof Error ? err.message : String(err)
      }
      assert(message.includes('工具版本不匹配'), `实际错误: ${message}`)
    })

    await check('非法 version 在加载时直接报错', () => {
      let message = ''
      try {
        jsTool.describeToolFile(join(home, 'capabilities', 'tools', 'bad_version.js'))
      } catch (err) {
        message = err instanceof Error ? err.message : String(err)
      }
      assert(message.includes('version 无效'), `实际错误: ${message}`)
    })
  }
)

await rm(root, { recursive: true, force: true })

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
