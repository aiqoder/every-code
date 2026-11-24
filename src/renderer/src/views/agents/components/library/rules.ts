import type { LibraryParam, LibrarySkill, LibraryTool } from '@/api/library'

/**
 * 工具库 / 技能库共用的展示与校验规则，与服务端及 Web 控制台保持一致。
 */

/**
 * 内置工具名，大小写无关，与服务端 agentdef.IsReservedTool 保持一致。
 * 自建工具不能占用这些名字，否则模型会按用户写的描述去调用一个
 * 「叫 read、实际不是 read」的工具。
 */
export const RESERVED_TOOL_NAMES = new Set([
  'skill_runner',
  'skill_call',
  'task',
  'askquestion',
  'todowriter',
  'read',
  'write',
  'edit',
  'rm',
  'grep',
  'find',
  'shell_exec',
  'write_stdin',
  'bash_output',
  'kill_shell',
  'webfetch'
])

export const ORIGIN_LABELS: Record<string, string> = {
  predefined: '服务端预定义',
  custom: '自建',
  package: '插件包'
}

export const EXECUTOR_LABELS: Record<string, string> = {
  server: '服务端执行',
  client: '客户端执行',
  http: 'HTTP 接口'
}

export const PROTOCOL_LABELS: Record<string, string> = {
  server: '服务端',
  websocket: '客户端',
  http: 'HTTP'
}

export function originOf(tool: LibraryTool): string {
  return tool.origin || 'custom'
}

/**
 * 插件包同步出来的库条目（工具 / 技能）。
 * 客户端工具库、技能库只维护用户自己建的东西，包条目随插件同步，不进这两个视角。
 * 服务端老版本可能只给 packageId 不给 origin，两种都认。
 */
export function isPackageEntry(item: { origin?: string; packageId?: string }): boolean {
  return item.origin === 'package' || (item.packageId ?? '').trim() !== ''
}

/** 执行方才是「谁真正跑这个工具」的权威字段；protocol 只是传输形式。 */
export function executorOf(tool: LibraryTool): string {
  if (tool.executor) return tool.executor
  return tool.protocol === 'http' ? 'http' : 'client'
}

/** 预定义与包条目的定义权不在界面上：预定义随代码升级，包条目随客户端同步。 */
export function canEditTool(tool: LibraryTool): boolean {
  return !tool.readonly && !tool.isGlobal
}

export function readonlyToolTip(tool: LibraryTool): string {
  if (originOf(tool) === 'predefined') {
    return '服务端预定义工具的名称、描述与参数都随服务端版本升级，这里不可修改；需要不同的能力请另起一个工具名。'
  }
  if (originOf(tool) === 'package') {
    return '这个工具由插件包提供，请修改插件后在「已安装」里重新注册。'
  }
  return '全局工具由管理员维护，当前账号只读。'
}

export function toolWhere(tool: LibraryTool): string {
  if (originOf(tool) === 'package') {
    return tool.packageVersion
      ? `${tool.packageId} @ ${tool.packageVersion}`
      : tool.packageId || '插件包'
  }
  if (executorOf(tool) === 'server') return '服务端进程内'
  if (executorOf(tool) === 'client') return '桌面客户端'
  return tool.http?.url || '未填 URL'
}

export function skillWhere(skill: LibrarySkill): string {
  if (skill.protocol === 'http') return skill.http?.url || '未填 URL'
  if (skill.protocol === 'server') {
    return skill.folder ? `data/skills/${skill.folder}` : '服务端正文'
  }
  return skill.folder || '未填目录'
}

export function countParams(params: LibraryParam[]): number {
  let total = 0
  const walk = (list: LibraryParam[]): void => {
    for (const param of list ?? []) {
      total += 1
      if (param.children?.length) walk(param.children)
    }
  }
  walk(params)
  return total
}

/** 校验 HTTP URL，返回错误文案；合法时返回 null。 */
export function httpUrlError(raw: string): string | null {
  const value = raw.trim()
  if (!value) return '请填写 URL'
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return 'URL 需要以 http 或 https 开头'
    }
  } catch {
    return 'URL 格式不正确'
  }
  return null
}

/** 递归校验参数表，返回第一条错误文案；合法时返回 null。 */
export function paramsError(list: LibraryParam[], trail = ''): string | null {
  const names = new Set<string>()
  for (const param of list) {
    const name = param.name.trim()
    const where = trail ? `${trail}.${name || '未命名'}` : name || '未命名'
    if (!name) return '参数名称不能为空'
    if (names.has(name)) return `参数名称重复：${where}`
    names.add(name)
    const enumText = param.enumValue?.trim()
    if (enumText) {
      try {
        const parsed = JSON.parse(enumText) as unknown
        if (!Array.isArray(parsed)) return `参数 ${where} 的枚举必须是 JSON 数组`
      } catch {
        return `参数 ${where} 的枚举必须是 JSON 数组`
      }
    }
    if (param.children?.length) {
      const child = paramsError(param.children, where)
      if (child) return child
    }
  }
  return null
}

export function cloneParams(list: LibraryParam[]): LibraryParam[] {
  return list.map((param) => ({ ...param, children: cloneParams(param.children ?? []) }))
}

export function emptyParam(): LibraryParam {
  return {
    name: '',
    paramType: 'string',
    description: '',
    isRequired: false,
    enumValue: '',
    defaultValue: '',
    itemType: '',
    children: []
  }
}
