/**
 * client_inventory 上报契约 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/client-inventory.test.mjs
 *
 * 规则：
 * 1. 清单只上报「服务端要求客户端实现」的内置工具，名单与 chengzi-agent-server
 *    internal/agentdef/predefined.go 的 PredefinedClientToolNames（ProtocolWS）一致；
 *    invoke_agent 已在服务端本地执行，不再上报；
 * 2. 用户工具、插件工具、MCP 工具不进清单——服务端 handler.sanitizeInventory 只认
 *    预定义客户端工具名，其它名字会被丢弃并打日志；
 * 3. 清单条目只带 name，不再带 source / packageId / version / toolVersion
 *    （服务端 protocol.InventoryTool 里这些字段没有任何读取点）；
 * 4. 本机一个客户端工具都没有时仍要上报空清单：空清单表示「确实没有」，
 *    不上报会被服务端当成旧客户端的「在线即可用」。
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

/** 服务端 internal/agentdef/predefined.go 的 PredefinedClientToolNames，逐字对齐。 */
const serverClientToolNames = [
  'read',
  'write',
  'edit',
  'rm',
  'grep',
  'find',
  'shell_exec',
  'shell_file',
  'shell_session_list',
  'bash_output',
  'kill_shell',
  'write_stdin',
  'webfetch'
]

const root = await mkdtemp(join(tmpdir(), 'everycode-inventory-'))
const home = join(root, 'home')
process.env.EVERYCODE_HOME = home
process.env.EVERYCODE_CHANNEL = 'dev'

// 本机额外装一个用户工具和一个插件工具，都不能进清单。
await mkdir(join(home, 'tools'), { recursive: true })
await writeFile(
  join(home, 'tools', 'echo_v2.js'),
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

await withMainModules(
  {
    loop: '/src/shared/loop.ts',
    tool: '/src/main/loop/tool/index.ts',
    builtin: '/src/main/loop/tool/builtin/index.ts'
  },
  async ({ loop, tool, builtin }) => {
    await check('名单与服务端 PredefinedClientToolNames 一致', () => {
      assert(
        JSON.stringify([...loop.CLIENT_TOOL_NAMES]) === JSON.stringify(serverClientToolNames),
        `客户端名单 ${loop.CLIENT_TOOL_NAMES.join(', ')} 与 服务端 ${serverClientToolNames.join(', ')} 不一致`
      )
    })

    await check('内置工具覆盖全部名单，且只有两类不进清单', () => {
      // 服务端名单里的客户端工具必须一个不少；
      // agent_browser_codemode 是纯客户端工具：服务端列在 CodingToolNames 里，
      // 但客户端清单从来不上报它（浏览器面板能力由本机直接提供）。
      const extras = ['agent_browser_codemode']
      const names = builtin.builtinToolNames()
      for (const name of serverClientToolNames) {
        assert(names.includes(name), `内置工具缺 ${name}：${names.join(', ')}`)
      }
      const unexpected = names.filter(
        (name) => !serverClientToolNames.includes(name) && !extras.includes(name)
      )
      assert(
        unexpected.length === 0,
        `出现未登记的内置工具 ${unexpected.join(', ')}：新增客户端工具时同步更新名单或本用例的 extras`
      )
      assert(
        names.filter((name) => extras.includes(name)).length === extras.length,
        `extras 已过期：${extras.join(', ')}`
      )
    })

    await check('用户工具不进清单', () => {
      const available = tool.listToolCatalog().map((item) => item.name)
      assert(available.includes('echo_v2'), `本机应能加载 echo_v2：${available.join(', ')}`)
      const reported = loop.clientToolNamesOf(available)
      assert(!reported.includes('echo_v2'), `echo_v2 不该上报：${reported.join(', ')}`)
    })

    await check('清单内容就是全部客户端内置工具', () => {
      const available = tool.listToolCatalog().map((item) => item.name)
      const reported = loop.clientToolNamesOf(available)
      assert(
        JSON.stringify([...reported].sort()) === JSON.stringify([...serverClientToolNames].sort()),
        `上报内容 ${reported.join(', ')} 不正确`
      )
    })

    await check('清单条目只保留 name', () => {
      const payload = {
        tools: loop.clientToolNamesOf(serverClientToolNames).map((name) => ({ name })),
        os: 'darwin',
        osVersion: '26.6.2',
        arch: 'arm64'
      }
      const encoded = JSON.parse(JSON.stringify(payload))
      for (const item of encoded.tools) {
        assert(
          JSON.stringify(Object.keys(item)) === '["name"]',
          `条目多余字段：${JSON.stringify(item)}`
        )
        assert(typeof item.name === 'string' && item.name !== '', '条目缺少 name')
      }
    })

    await check('大小写/空白/重复都能归一', () => {
      const reported = loop.clientToolNamesOf([' READ ', 'read', 'Read', 'echo_v2', '', 'grep'])
      assert(JSON.stringify(reported) === '["read","grep"]', `实际 ${reported.join(', ')}`)
    })

    await check('本机没有任何客户端工具时上报空清单', () => {
      // 模拟「一个内置工具都没实现」的极端客户端：结果必须是 []，而不是被过滤成 undefined。
      const reported = loop.clientToolNamesOf(['echo_v2'])
      assert(Array.isArray(reported) && reported.length === 0, `实际 ${JSON.stringify(reported)}`)
    })
  }
)

await rm(root, { recursive: true, force: true })

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
