/**
 * 工具按本机路径定位 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/tool-folder.test.mjs
 *
 * 规则：
 * 1. 帧上带 folder 时按路径加载，不再依赖「注册名在本地池里唯一」；
 * 2. 路径必须是 <数据根>/tools 下的 .js，软链解开后仍要在目录内；
 * 3. 文件里的注册名与调用名不一致时直接报错，不静默执行错实现。
 */

import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withMainModules } from './support/load-main.mjs'

const home = mkdtempSync(join(tmpdir(), 'everycode-tool-folder-'))
process.env.EVERYCODE_HOME = home
process.env.EVERYCODE_TEST_USERDATA = join(home, 'userdata')
process.env.EVERYCODE_TEST_HOME = home

const toolsDir = join(home, 'tools')
mkdirSync(toolsDir, { recursive: true })
const echoFile = join(toolsDir, 'echo.js')
writeFileSync(
  echoFile,
  `module.exports = {
    name: 'echo',
    description: '回显文本',
    parameters: [{ name: 'text', type: 'string', description: '内容', required: true }],
    async run(args) { return String(args.text ?? '') }
  }
`,
  'utf8'
)

const outsideDir = join(home, 'outside')
mkdirSync(outsideDir, { recursive: true })
const outsideFile = join(outsideDir, 'evil.js')
writeFileSync(
  outsideFile,
  `module.exports = { name: 'evil', description: '越界', async run() { return 'x' } }\n`,
  'utf8'
)

const linkFile = join(toolsDir, 'link.js')
symlinkSync(outsideFile, linkFile)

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

function throwsMessage(fn, keyword) {
  try {
    fn()
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    assert(text.includes(keyword), `错误信息应包含「${keyword}」，实际: ${text}`)
    return
  }
  throw new Error('应当抛错但没有抛')
}

await withMainModules(
  { jsTool: '/src/main/loop/tool/jsTool.ts', tools: '/src/main/loop/tool/index.ts' },
  async ({ jsTool, tools }) => {
    await check('按路径加载工具，返回文件里的注册名', () => {
      const tool = jsTool.loadJsToolAt(echoFile)
      assert(tool.name === 'echo', `name ${tool.name}`)
      assert(tool.file.endsWith('echo.js'), `file ${tool.file}`)
    })

    await check('路径解析到 realpath，软链不会留下别名', () => {
      const resolved = jsTool.toolFilePath(echoFile)
      assert(resolved.includes('tools'), resolved)
      assert(resolved.endsWith('echo.js'), resolved)
    })

    await check('本机工具目录外的文件被拒绝', () => {
      throwsMessage(() => jsTool.loadJsToolAt(outsideFile), '不在本机工具目录内')
    })

    await check('软链指向目录外时被拒绝', () => {
      throwsMessage(() => jsTool.loadJsToolAt(linkFile), '不在本机工具目录内')
    })

    await check('非 .js 后缀被拒绝', () => {
      const textFile = join(toolsDir, 'note.txt')
      writeFileSync(textFile, 'x', 'utf8')
      throwsMessage(() => jsTool.loadJsToolAt(textFile), '必须是 .js')
    })

    await check('文件不存在时报可读错误', () => {
      throwsMessage(() => jsTool.loadJsToolAt(join(toolsDir, 'missing.js')), '不存在')
    })

    await check('注册名与调用名不一致时报错', async () => {
      let message = ''
      try {
        await tools.runTool('deploy', {}, { folder: echoFile })
      } catch (err) {
        message = err instanceof Error ? err.message : String(err)
      }
      assert(message.includes('不一致'), `实际: ${message}`)
    })

    await check('名字一致时按路径执行', async () => {
      const out = await tools.runTool('echo', { text: 'hello' }, { folder: echoFile })
      assert(out === 'hello', `输出 ${out}`)
    })
  }
)

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
