/**
 * 工具库 / 技能库前端校验规则回归。
 *
 * 运行：node --experimental-strip-types tests/library-rules.test.mjs
 *
 * 规则与服务端 normalizeParams / normalizeHTTP / EditableInConsole 对齐：
 * 1. 参数名必填、同层不重名，枚举必须是 JSON 数组，递归校验子字段；
 * 2. HTTP URL 只接受 http/https；
 * 3. 预定义 / 插件包 / 全局条目只读，自建条目可编辑。
 */
import {
  RESERVED_TOOL_NAMES,
  canEditTool,
  countParams,
  emptyParam,
  executorOf,
  httpUrlError,
  isPackageEntry,
  paramsError,
  skillWhere,
  toolWhere
} from '../src/renderer/src/views/agents/components/library/rules.ts'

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

function assert(condition, msg) {
  if (!condition) throw new Error(msg || '断言失败')
}

function tool(overrides = {}) {
  return {
    id: 1,
    name: 'query_order',
    displayName: '',
    description: '',
    protocol: 'websocket',
    parameters: [],
    http: null,
    usedBy: 0,
    isGlobal: false,
    origin: 'custom',
    executor: '',
    readonly: false,
    packageId: '',
    packageVersion: '',
    ...overrides
  }
}

function param(overrides = {}) {
  return { ...emptyParam(), ...overrides }
}

check('保留名覆盖内置工具', () => {
  for (const name of ['read', 'write', 'edit', 'shell_exec', 'webfetch', 'skill_call', 'task']) {
    assert(RESERVED_TOOL_NAMES.has(name), `${name} 应在保留名单里`)
  }
  assert(!RESERVED_TOOL_NAMES.has('query_order'), '自建名不应被保留')
})

check('参数：空表合法，空名 / 重名报错', () => {
  assert(paramsError([]) === null, '空参数表应合法')
  assert(paramsError([param()]) !== null, '空参数名应报错')
  assert(paramsError([param({ name: 'a' }), param({ name: 'a' })]) !== null, '同层重名应报错')
  assert(paramsError([param({ name: 'a' }), param({ name: 'b' })]) === null, '正常参数应合法')
})

check('参数：枚举必须是 JSON 数组', () => {
  assert(paramsError([param({ name: 'a', enumValue: '["x","y"]' })]) === null, 'JSON 数组应合法')
  assert(paramsError([param({ name: 'a', enumValue: 'x,y' })]) !== null, '裸文本应报错')
  assert(paramsError([param({ name: 'a', enumValue: '{"x":1}' })]) !== null, '对象应报错')
})

check('参数：递归校验子字段并带路径', () => {
  const bad = param({
    name: 'filter',
    paramType: 'object',
    children: [param({ name: '' })]
  })
  const err = paramsError([bad])
  assert(err !== null, '子字段空名应报错')
  const dup = param({
    name: 'filter',
    paramType: 'object',
    children: [param({ name: 'k' }), param({ name: 'k' })]
  })
  assert((paramsError([dup]) || '').includes('filter.k'), '错误文案应带父级路径')
})

check('参数计数含子字段', () => {
  const list = [
    param({ name: 'a' }),
    param({ name: 'b', paramType: 'object', children: [param({ name: 'c' })] })
  ]
  assert(countParams(list) === 3, '应统计到 3 个参数')
})

check('HTTP URL 校验', () => {
  assert(httpUrlError('') !== null, '空 URL 应报错')
  assert(httpUrlError('ftp://x.com') !== null, '非 http(s) 应报错')
  assert(httpUrlError('不是地址') !== null, '非法地址应报错')
  assert(httpUrlError('https://example.com/api') === null, 'https 应合法')
  assert(httpUrlError('http://127.0.0.1:8182/api') === null, 'http 应合法')
})

check('只读规则：预定义 / 插件包 / 全局不可编辑', () => {
  assert(canEditTool(tool()), '自建条目应可编辑')
  assert(!canEditTool(tool({ readonly: true, origin: 'package' })), '包条目应只读')
  assert(!canEditTool(tool({ readonly: true, origin: 'predefined' })), '预定义应只读')
  assert(!canEditTool(tool({ isGlobal: true })), '全局条目应只读')
})

check('插件包条目不进用户库视角', () => {
  assert(!isPackageEntry(tool()), '自建工具不是包条目')
  assert(isPackageEntry(tool({ origin: 'package' })), 'origin=package 是包条目')
  assert(isPackageEntry(tool({ origin: 'custom', packageId: 'demo' })), '有 packageId 也是包条目')
  assert(!isPackageEntry({ origin: 'custom', packageId: '' }), '空 packageId 的自建条目保留')
})

check('执行方与位置展示', () => {
  assert(executorOf(tool({ protocol: 'http' })) === 'http', 'http 协议默认 http 执行')
  assert(executorOf(tool()) === 'client', 'websocket 默认客户端执行')
  assert(executorOf(tool({ executor: 'server' })) === 'server', 'executor 字段优先')
  assert(
    toolWhere(tool({ origin: 'package', packageId: 'demo', packageVersion: '1.0.0' })) ===
      'demo @ 1.0.0',
    '包条目应展示来源包'
  )
  assert(
    toolWhere(tool({ protocol: 'http', http: { url: 'https://x.com', headers: [] } })) ===
      'https://x.com',
    'http 工具应展示 URL'
  )
})

check('技能位置展示', () => {
  const base = {
    id: 1,
    name: 's',
    description: '',
    protocol: 'server',
    folder: 'my-skill',
    content: '',
    http: null,
    usedBy: 0,
    isGlobal: false
  }
  assert(skillWhere(base) === 'data/skills/my-skill', '服务端技能应展示目录')
  assert(
    skillWhere({ ...base, protocol: 'websocket', folder: '/tmp/s' }) === '/tmp/s',
    '客户端技能应展示本机目录'
  )
  assert(
    skillWhere({ ...base, protocol: 'websocket', folder: '' }) === '未填目录',
    '缺目录要有提示'
  )
})

if (failed > 0) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
