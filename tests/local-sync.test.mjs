/**
 * 本机能力 → 服务端请求体映射 —— 回归测试。
 *
 * 运行：node --experimental-strip-types tests/local-sync.test.mjs
 *
 * 规则：
 * 1. 工具/技能只映射可用条目（error 为空），同名只取第一个；
 * 2. 工具参数映射为服务端的 paramType / isRequired 字段，协议固定 websocket；
 * 3. 技能 folder 原样上报本机绝对路径；
 * 4. MCP 只有连接成功才回传工具目录，失败/未连接时不覆盖服务端已有目录；
 * 5. MCP 传输方式只接受 stdio / http / sse，其它值按 stdio。
 */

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

const clientId = 'client-test'

function tool(overrides = {}) {
  return {
    kind: 'tools',
    id: 'echo',
    name: 'echo',
    description: '回显',
    toolVersion: '1.0.0',
    parameters: [{ name: 'text', type: 'string', description: '文本', required: true }],
    path: '/tmp/tools/echo.js',
    size: 10,
    modifiedAt: '2026-01-01T00:00:00.000Z',
    error: '',
    ...overrides
  }
}

function skill(overrides = {}) {
  return {
    kind: 'skills',
    id: 'reviewer',
    name: 'reviewer',
    description: '审查',
    path: '/Users/me/.every-buddy/skills/reviewer',
    fileCount: 3,
    size: 100,
    modifiedAt: '2026-01-01T00:00:00.000Z',
    error: '',
    ...overrides
  }
}

function mcp(overrides = {}) {
  return {
    kind: 'mcp',
    slug: 'filesystem',
    name: 'filesystem',
    description: '',
    path: '/tmp/mcp/filesystem.json',
    size: 10,
    modifiedAt: '2026-01-01T00:00:00.000Z',
    config: {
      name: '文件系统',
      description: '读写本机文件',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'server-filesystem'],
      env: { TOKEN: 'x' },
      url: '',
      headers: {},
      enabled: true,
      tools: []
    },
    error: '',
    ...overrides
  }
}

await withMainModules({ sync: '/src/shared/sync.ts' }, async ({ sync }) => {
  await check('工具映射协议与参数字段', () => {
    const [input] = sync.toolSyncInputs([tool()], clientId)
    assert(input.name === 'echo', '名字丢失')
    assert(input.protocol === 'websocket', `协议 ${input.protocol}`)
    assert(input.clientId === clientId, 'clientId 丢失')
    assert(input.parameters.length === 1, '参数数量不对')
    const param = input.parameters[0]
    assert(param.paramType === 'string', `paramType ${param.paramType}`)
    assert(param.isRequired === true, 'isRequired 丢失')
    // 工具也要带本机绝对路径：服务端执行时按路径下发，客户端据此定位脚本文件。
    assert(input.folder === '/tmp/tools/echo.js', `folder ${input.folder}`)
  })

  await check('工具跳过错误条目与同名条目', () => {
    const inputs = sync.toolSyncInputs(
      [
        tool(),
        tool({ error: '加载失败' }),
        tool({ id: 'echo2', name: 'echo' }),
        tool({ id: 'x', name: '' })
      ],
      clientId
    )
    assert(inputs.length === 1, `实际 ${inputs.length}`)
    assert(inputs[0].name === 'echo', inputs[0].name)
  })

  await check('技能 folder 用本机绝对路径', () => {
    const [input] = sync.skillSyncInputs([skill()], clientId)
    assert(input.protocol === 'websocket', `协议 ${input.protocol}`)
    assert(input.folder === '/Users/me/.every-buddy/skills/reviewer', `folder ${input.folder}`)
  })

  await check('技能跳过错误/重复/空 folder', () => {
    const inputs = sync.skillSyncInputs(
      [
        skill(),
        skill({ id: 'dup' }),
        skill({ id: 'bad', error: '没有 SKILL.md' }),
        skill({ id: 'nofolder', name: 'nofolder', path: '' })
      ],
      clientId
    )
    assert(inputs.length === 1, `实际 ${inputs.length}`)
  })

  await check('MCP 配置映射与目录回传', () => {
    const plans = sync.mcpServerSyncPlans(
      [mcp()],
      {
        filesystem: {
          slug: 'filesystem',
          status: 'connected',
          error: '',
          tools: [{ name: 'read_file', description: '读', inputSchema: {} }]
        }
      },
      clientId
    )
    assert(plans.length === 1, '计划丢失')
    const plan = plans[0]
    assert(plan.input.transport === 'stdio', plan.input.transport)
    assert(plan.input.command === 'npx', plan.input.command)
    assert(plan.catalog?.tools.length === 1, '目录没有回传')
  })

  await check('MCP 连接失败时不回传目录', () => {
    const [plan] = sync.mcpServerSyncPlans(
      [mcp()],
      { filesystem: { slug: 'filesystem', status: 'error', error: '连不上', tools: [] } },
      clientId
    )
    assert(plan.catalog === null, '失败时不该带目录')
  })

  await check('MCP 未知传输方式按 stdio', () => {
    const item = mcp()
    item.config.transport = 'grpc'
    const [plan] = sync.mcpServerSyncPlans([item], {}, clientId)
    assert(plan.input.transport === 'stdio', plan.input.transport)
  })

  await check('MCP 解析失败的条目跳过', () => {
    const plans = sync.mcpServerSyncPlans(
      [mcp({ error: 'JSON 解析失败', config: null })],
      {},
      clientId
    )
    assert(plans.length === 0, `实际 ${plans.length}`)
  })
})

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
