/**
 * MCP 服务编辑器的表单 ↔ JSON 互转。
 *
 * JSON 形态与后端 /api/mcp/servers 请求体同构（name/transport/command/args/env/
 * url/headers/enabled），也接近 Claude Desktop 等客户端的配置写法，方便用户
 * 直接粘贴一份已有配置。表单侧把 args/env/headers 用「每行一项 / KEY=VALUE」
 * 编辑，转换在这里集中处理，组件只负责渲染。
 */

export interface McpFormState {
  name: string
  description: string
  transport: string
  command: string
  argsText: string
  envText: string
  url: string
  headersText: string
  enabled: boolean
}

export const emptyMcpForm: McpFormState = {
  name: '',
  description: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  envText: '',
  url: '',
  headersText: '',
  enabled: true
}

export function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

export function linesToMap(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of linesOf(text)) {
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return out
}

/** 空值也要输出（`KEY=` 表示空字符串配置），保证 JSON↔表单往返不丢键。 */
export function mapToLines(map: Record<string, string> | null | undefined): string {
  return Object.entries(map || {})
    .map(([key, value]) => `${key}=${value == null ? '' : value}`)
    .join('\n')
}

/** 表单 → 可编辑 JSON 对象。空的可选字段不输出，减少噪音。 */
export function formToConfigJson(form: McpFormState): Record<string, unknown> {
  const data: Record<string, unknown> = { name: form.name.trim() }
  if (form.description.trim()) data.description = form.description.trim()
  data.transport = form.transport
  if (form.transport === 'stdio') {
    data.command = form.command.trim()
    const args = linesOf(form.argsText)
    if (args.length) data.args = args
    const env = linesToMap(form.envText)
    if (Object.keys(env).length) data.env = env
  } else {
    data.url = form.url.trim()
    const headers = linesToMap(form.headersText)
    if (Object.keys(headers).length) data.headers = headers
  }
  data.enabled = form.enabled
  return data
}

/**
 * JSON 文本 → 表单状态。
 *
 * strict=true（保存路径）：字段级校验，不合法抛中文错误。
 * strict=false（表单/JSON 切换）：只要求 JSON 语法正确、顶层是对象；
 * 其余字段尽力映射，允许空 name、未知 transport 等半成品状态，
 * 这样新建未填写时也能自由来回切换，真正的问题留给保存时再拦。
 */
export function applyConfigJson(text: string, strict = true): McpFormState {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('JSON 解析失败，请检查括号、逗号与引号')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('JSON 顶层必须是一个对象')
  }
  const data = raw as Record<string, unknown>

  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (strict && !name) {
    throw new Error('name 必须是非空字符串')
  }
  const transport =
    typeof data.transport === 'string' && data.transport.trim()
      ? data.transport.trim().toLowerCase()
      : 'stdio'
  if (strict && transport !== 'stdio' && transport !== 'http' && transport !== 'sse') {
    throw new Error('transport 只能是 stdio、http 或 sse')
  }
  if (strict && Array.isArray(data.args) && data.args.some((item) => typeof item !== 'string')) {
    throw new Error('args 必须是字符串数组')
  }
  if (strict && data.env != null && !isStringRecord(data.env)) {
    throw new Error('env 必须是字符串键值对象')
  }
  if (strict && data.headers != null && !isStringRecord(data.headers)) {
    throw new Error('headers 必须是字符串键值对象')
  }

  return {
    name,
    description: typeof data.description === 'string' ? data.description : '',
    transport,
    command: typeof data.command === 'string' ? data.command : '',
    // 宽松模式下尽量把非字符串项也带回来，避免切换时丢内容。
    argsText: Array.isArray(data.args) ? data.args.map(fieldText).join('\n') : '',
    envText: mapToLines(looseRecord(data.env)),
    url: typeof data.url === 'string' ? data.url : '',
    headersText: mapToLines(looseRecord(data.headers)),
    enabled: data.enabled === undefined ? true : data.enabled === true
  }
}

function fieldText(raw: unknown): string {
  if (raw == null) return ''
  if (typeof raw === 'string') return raw
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  try {
    return JSON.stringify(raw)
  } catch {
    return ''
  }
}

/** 宽松映射：任何对象都按字符串键值尽力转文本，不报错。 */
function looseRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    out[key] = fieldText(value)
  }
  return out
}

function isStringRecord(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  return Object.values(raw as Record<string, unknown>).every(
    (value) => typeof value === 'string' || typeof value === 'number'
  )
}
