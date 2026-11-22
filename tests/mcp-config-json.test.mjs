/**
 * MCP 编辑器「表单 ↔ JSON」互转回归。
 * 运行：node tests/mcp-config-json.test.mjs（Node ≥22.18 原生剥离 TS 类型）
 */
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

const { applyConfigJson, emptyMcpForm, formToConfigJson, linesToMap, mapToLines } = await import(
  pathToFileURL(join(root, 'src/renderer/src/lib/mcpConfigJson.ts')).href
)

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log(`ok - ${name}`)
}

const stdioForm = {
  ...emptyMcpForm,
  name: '  文件系统  ',
  description: '读本地文件',
  command: ' /usr/local/bin/npx ',
  argsText: '-y\n@modelcontextprotocol/server-filesystem\n\n/Users/me/docs\n',
  envText: 'API_KEY=xxx\nEMPTY=\nBADLINE\n',
  enabled: false
}

check('stdio 表单 → JSON：去空白、空行丢弃、键值解析', () => {
  const json = formToConfigJson(stdioForm)
  assert.equal(json.name, '文件系统')
  assert.equal(json.command, '/usr/local/bin/npx')
  assert.deepEqual(json.args, ['-y', '@modelcontextprotocol/server-filesystem', '/Users/me/docs'])
  assert.deepEqual(json.env, { API_KEY: 'xxx', EMPTY: '' })
  assert.equal(json.enabled, false)
  assert.equal(json.url, undefined)
})

check('JSON → 表单 → JSON 往返一致', () => {
  const json = formToConfigJson(stdioForm)
  const back = applyConfigJson(JSON.stringify(json))
  assert.deepEqual(formToConfigJson(back), json)
  assert.equal(back.transport, 'stdio')
})

check('粘贴带 slug 的外部配置：slug 被忽略，不再进入表单/请求体', () => {
  const form = applyConfigJson(
    '{"name":"fs","slug":"filesystem","command":"/bin/echo","transport":"stdio"}'
  )
  assert.equal('slug' in form, false)
  assert.equal(formToConfigJson(form).slug, undefined)
})

check('http 表单 → url/headers', () => {
  const json = formToConfigJson({
    ...emptyMcpForm,
    name: '远程',
    transport: 'http',
    url: ' https://example.com/mcp ',
    headersText: 'Authorization=Bearer t\n'
  })
  assert.equal(json.url, 'https://example.com/mcp')
  assert.deepEqual(json.headers, { Authorization: 'Bearer t' })
  assert.equal(json.command, undefined)
  assert.equal(json.args, undefined)
})

check('空可选字段不写入 JSON', () => {
  const json = formToConfigJson({ ...emptyMcpForm, name: 'x' })
  assert.deepEqual(json, { name: 'x', transport: 'stdio', command: '', enabled: true })
})

check('缺 transport / enabled 默认 stdio 与启用', () => {
  const form = applyConfigJson('{"name":"x","command":"/bin/echo"}')
  assert.equal(form.transport, 'stdio')
  assert.equal(form.enabled, true)
})

check('sse 传输与 headers 解析', () => {
  const form = applyConfigJson(
    '{"name":"s","transport":"SSE","url":"http://h/sse","headers":{"X":"1"}}'
  )
  assert.equal(form.transport, 'sse')
  assert.equal(form.headersText, 'X=1')
})

check('坏 JSON 报解析错误', () => {
  assert.throws(() => applyConfigJson('{"name": "x",}'), /JSON 解析失败/)
})

check('顶层非对象被拒', () => {
  assert.throws(() => applyConfigJson('[{"name":"x"}]'), /顶层必须是/)
  assert.throws(() => applyConfigJson('"x"'), /顶层必须是/)
})

check('name 必填', () => {
  assert.throws(() => applyConfigJson('{"name":"   "}'), /name 必须是非空字符串/)
  assert.throws(() => applyConfigJson('{"command":"x"}'), /name 必须是非空字符串/)
})

check('transport 白名单', () => {
  assert.throws(() => applyConfigJson('{"name":"x","transport":"ws"}'), /transport 只能是/)
})

check('args 必须是字符串数组', () => {
  assert.throws(() => applyConfigJson('{"name":"x","args":[1]}'), /args 必须是字符串数组/)
})

check('env 嵌套对象被拒', () => {
  assert.throws(
    () => applyConfigJson('{"name":"x","env":{"A":{"b":1}}}'),
    /env 必须是字符串键值对象/
  )
})

check('KEY=VALUE 解析与输出（空值保留）', () => {
  assert.deepEqual(linesToMap('A=1\n=2\nB=3\nC='), { A: '1', B: '3', C: '' })
  assert.equal(mapToLines({ A: '1', B: '' }), 'A=1\nB=')
})

// ---------- 宽松模式：表单/JSON 切换 ----------

check('宽松模式：空对象也能切回表单', () => {
  const form = applyConfigJson('{}', false)
  assert.equal(form.name, '')
  assert.equal(form.transport, 'stdio')
  assert.equal(form.enabled, true)
})

check('宽松模式：空 name / 非法 transport 不拦，保留原值', () => {
  const form = applyConfigJson('{"name":"","transport":"ws"}', false)
  assert.equal(form.name, '')
  assert.equal(form.transport, 'ws')
})

check('宽松模式：args 非字符串也带回内容', () => {
  const form = applyConfigJson('{"name":"x","args":[1,true,null,{"k":2}]}', false)
  assert.deepEqual(form.argsText.split('\n'), ['1', 'true', '', '{"k":2}'])
})

check('宽松模式：env 嵌套对象转文本，不丢键', () => {
  const form = applyConfigJson('{"name":"x","env":{"A":{"b":1}}}', false)
  assert.equal(form.envText, 'A={"b":1}')
})

check('宽松模式仍拦 JSON 语法与顶层类型错误', () => {
  assert.throws(() => applyConfigJson('{"name":}', false), /JSON 解析失败/)
  assert.throws(() => applyConfigJson('[]', false), /顶层必须是/)
})

console.log(`\n${passed}/${passed} passed`)
