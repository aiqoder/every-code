import request from '@/utils/request'
import { ensureClientId } from '@/lib/clientId'

/**
 * 服务端工具库 / 技能库（用户自己的条目）。
 *
 * 工具与技能是独立库条目，智能体只绑定它们的 ID。这里只走 /library/*：
 * 管理员维护的全局条目在列表里只读展示，预定义与插件包条目不可改删。
 * 契约与服务端 internal/logic/agent/library_logic.go 保持一致。
 */

export type ToolProtocol = 'http' | 'websocket'
export type SkillProtocol = 'server' | 'websocket' | 'http'
export type ParamType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'

export interface LibraryParam {
  name: string
  paramType: ParamType | string
  description: string
  isRequired: boolean
  enumValue: string
  defaultValue: string
  itemType: string
  children: LibraryParam[]
}

export interface LibraryHttpConfig {
  url: string
  headers: { key: string; value: string }[]
}

export interface LibraryTool {
  id: number
  name: string
  /** 展示名；预定义工具用它，自建工具为空。 */
  displayName: string
  description: string
  protocol: string
  parameters: LibraryParam[]
  http: LibraryHttpConfig | null
  /** 绑定该工具的智能体数量。 */
  usedBy: number
  /** 管理员维护的全局条目，普通用户只读。 */
  isGlobal: boolean
  /** 来源：predefined 服务端预定义 / custom 自建 / package 插件包同步。 */
  origin: string
  /** 执行方：server 服务端进程 / client 桌面客户端 / http 第三方接口。 */
  executor: string
  /** 预定义与包条目在控制台不可改删。 */
  readonly: boolean
  packageId: string
  packageVersion: string
  /** 归属客户端；空串表示历史共享数据，所有客户端可见。 */
  clientId: string
}

export interface LibrarySkill {
  id: number
  name: string
  description: string
  protocol: string
  folder: string
  content: string
  http: LibraryHttpConfig | null
  usedBy: number
  isGlobal: boolean
  /** 来源：custom 自建 / package 插件包同步；老版本服务端可能不返回。 */
  origin?: string
  /** 包私有条目所属的插件包 ID；自建条目为空串。 */
  packageId?: string
}

export interface LibraryToolBody {
  name: string
  description: string
  protocol: string
  parameters: LibraryParam[]
  http?: LibraryHttpConfig
}

export interface LibrarySkillBody {
  name: string
  description: string
  protocol: string
  folder: string
  content: string
  http?: LibraryHttpConfig
}

export interface LibrarySkillFile {
  path: string
  size: number
}

export interface LibrarySkillFileList {
  skillId: number
  folder: string
  files: LibrarySkillFile[]
}

export interface LibrarySkillFileContent {
  path: string
  content: string
}

export interface ImportSkillResult {
  skill: LibrarySkill
  fileCount: number
}

/** 上传 / 导入 / 导出可能超过默认 15s，单独放宽。 */
const TRANSFER_TIMEOUT = 120_000

// ---------- 工具库 ----------

export async function listLibraryTools(): Promise<LibraryTool[]> {
  const data = (await request.get('/library/tools', {
    params: { clientId: ensureClientId() }
  })) as { list?: unknown } | null
  return Array.isArray(data?.list) ? data.list.map(normalizeTool) : []
}

export async function getLibraryTool(id: number): Promise<LibraryTool> {
  return normalizeTool(await request.get(`/library/tools/${id}`))
}

export async function createLibraryTool(body: LibraryToolBody): Promise<LibraryTool> {
  // 自建工具归属本机客户端，其它客户端的工具库看不到。
  return normalizeTool(
    await request.post('/library/tools', { ...body, clientId: ensureClientId() })
  )
}

export async function updateLibraryTool(id: number, body: LibraryToolBody): Promise<LibraryTool> {
  return normalizeTool(await request.put(`/library/tools/${id}`, body))
}

export function deleteLibraryTool(id: number): Promise<unknown> {
  return request.delete(`/library/tools/${id}`)
}

// ---------- 技能库 ----------

export async function listLibrarySkills(): Promise<LibrarySkill[]> {
  const data = (await request.get('/library/skills')) as { list?: unknown } | null
  return Array.isArray(data?.list) ? data.list.map(normalizeSkill) : []
}

export async function getLibrarySkill(id: number): Promise<LibrarySkill> {
  return normalizeSkill(await request.get(`/library/skills/${id}`))
}

export async function createLibrarySkill(body: LibrarySkillBody): Promise<LibrarySkill> {
  return normalizeSkill(await request.post('/library/skills', body))
}

export async function updateLibrarySkill(
  id: number,
  body: LibrarySkillBody
): Promise<LibrarySkill> {
  return normalizeSkill(await request.put(`/library/skills/${id}`, body))
}

export function deleteLibrarySkill(id: number): Promise<unknown> {
  return request.delete(`/library/skills/${id}`)
}

// ---------- 服务端技能目录文件 ----------

export async function listSkillFiles(id: number): Promise<LibrarySkillFileList> {
  const data = (await request.get(
    `/library/skills/${id}/files`
  )) as Partial<LibrarySkillFileList> | null
  return {
    skillId: typeof data?.skillId === 'number' ? data.skillId : id,
    folder: data?.folder ?? '',
    files: Array.isArray(data?.files) ? data.files : []
  }
}

export async function readSkillFile(id: number, path: string): Promise<LibrarySkillFileContent> {
  const data = (await request.get(`/library/skills/${id}/file`, {
    params: { path }
  })) as Partial<LibrarySkillFileContent> | null
  return { path: data?.path ?? path, content: data?.content ?? '' }
}

export async function saveSkillFile(
  id: number,
  path: string,
  content: string
): Promise<LibrarySkillFileContent> {
  const data = (await request.put(`/library/skills/${id}/file`, {
    path,
    content
  })) as Partial<LibrarySkillFileContent> | null
  return { path: data?.path ?? path, content: data?.content ?? content }
}

export async function uploadSkillFiles(
  id: number,
  dir: string,
  files: File[]
): Promise<LibrarySkillFileList> {
  const form = new FormData()
  form.append('dir', dir)
  files.forEach((file) => form.append('files', file, file.name))
  const data = (await request.post(`/library/skills/${id}/files`, form, {
    timeout: TRANSFER_TIMEOUT
  })) as Partial<LibrarySkillFileList> | null
  return {
    skillId: typeof data?.skillId === 'number' ? data.skillId : id,
    folder: data?.folder ?? '',
    files: Array.isArray(data?.files) ? data.files : []
  }
}

export function deleteSkillFile(id: number, path: string): Promise<unknown> {
  return request.delete(`/library/skills/${id}/file`, { params: { path } })
}

// ---------- 导入 / 导出 ----------

/** 导入 zip 压缩包为一个服务端技能。 */
export async function importSkillZip(file: File, name?: string): Promise<ImportSkillResult> {
  const form = new FormData()
  if (name) form.append('name', name)
  form.append('file', file, file.name)
  return normalizeImport(
    await request.post('/library/skills/import', form, { timeout: TRANSFER_TIMEOUT })
  )
}

/** 选择整个技能目录的一批文件导入。相对路径用 paths 字段保住（multipart 会剥目录）。 */
export async function importSkillFiles(
  files: File[],
  name?: string,
  paths?: string[]
): Promise<ImportSkillResult> {
  const form = new FormData()
  if (name) form.append('name', name)
  const relPaths =
    paths ??
    files.map(
      (file) => (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
    )
  files.forEach((file) => form.append('files', file, file.name))
  form.append('paths', JSON.stringify(relPaths))
  return normalizeImport(
    await request.post('/library/skills/import-files', form, { timeout: TRANSFER_TIMEOUT })
  )
}

// ---------- 外部技能生态导入（Claude Code / OpenCode） ----------

export type ExternalSkillSource = 'claude' | 'opencode'

export interface ExternalSkillEntry {
  name: string
  path: string
  description: string
}

interface RawExternalSkillRead {
  name: string
  path: string
  files: { relPath: string; base64: string }[]
}

/** 列出本机 Claude Code / OpenCode 里的技能候选。 */
export async function listExternalSkills(
  source: ExternalSkillSource
): Promise<ExternalSkillEntry[]> {
  const raw = (await window.api.loop.listExternalSkills(source)) as unknown[]
  if (!Array.isArray(raw)) return []
  return raw.map((item) => {
    const data = (item ?? {}) as Record<string, unknown>
    return {
      name: typeof data.name === 'string' ? data.name : '',
      path: typeof data.path === 'string' ? data.path : '',
      description: typeof data.description === 'string' ? data.description : ''
    }
  })
}

/**
 * 读取选中的外部技能目录并上传为服务端技能。
 * 主进程回 base64，这里解码成 File 后复用 import-files 通道。
 */
export async function importExternalSkill(
  source: ExternalSkillSource,
  entry: ExternalSkillEntry
): Promise<ImportSkillResult> {
  const read = (await window.api.loop.readExternalSkill(
    source,
    entry.name
  )) as Partial<RawExternalSkillRead> | null
  const list = Array.isArray(read?.files) ? read.files : []
  if (!list.length) throw new Error('技能目录里没有可导入的文件')
  const files: File[] = []
  const paths: string[] = []
  for (const item of list) {
    if (!item || typeof item.relPath !== 'string' || typeof item.base64 !== 'string') continue
    const bytes = Uint8Array.from(atob(item.base64), (char) => char.charCodeAt(0))
    files.push(new File([bytes], item.relPath.split('/').pop() || 'file'))
    paths.push(item.relPath)
  }
  if (!files.length) throw new Error('技能目录里没有可导入的文件')
  return importSkillFiles(files, entry.name || read?.name, paths)
}

/**
 * 下载技能 zip。Electron 里 a[download] 会触发系统「另存为」对话框。
 * 服务端出错时返回的是 JSON 而不是 zip，这里识别后抛出可读错误。
 */
export async function downloadSkillZip(id: number, fallbackName = 'skill'): Promise<void> {
  const blob = (await request.get(`/library/skills/${id}/export`, {
    responseType: 'blob',
    timeout: TRANSFER_TIMEOUT
  })) as Blob
  if (!(blob instanceof Blob)) throw new Error('下载失败：响应不是文件')
  if (blob.type.includes('application/json')) {
    let msg = '下载失败'
    try {
      const body = JSON.parse(await blob.text()) as { msg?: string; sysMsg?: string }
      msg = body.msg || body.sysMsg || msg
    } catch {
      // 保留默认文案
    }
    throw new Error(msg)
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${sanitizeFileName(fallbackName)}.zip`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

// ---------- 归一化 ----------

function normalizeTool(raw: unknown): LibraryTool {
  const data = (raw ?? {}) as Record<string, unknown>
  return {
    id: typeof data.id === 'number' ? data.id : 0,
    name: typeof data.name === 'string' ? data.name : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    description: typeof data.description === 'string' ? data.description : '',
    protocol: typeof data.protocol === 'string' ? data.protocol : '',
    parameters: normalizeParams(data.parameters),
    http: normalizeHttp(data.http),
    usedBy: typeof data.usedBy === 'number' ? data.usedBy : 0,
    isGlobal: data.isGlobal === true,
    origin: typeof data.origin === 'string' && data.origin ? data.origin : 'custom',
    executor: typeof data.executor === 'string' ? data.executor : '',
    readonly: data.readonly === true,
    packageId: typeof data.packageId === 'string' ? data.packageId : '',
    packageVersion: typeof data.packageVersion === 'string' ? data.packageVersion : '',
    clientId: typeof data.clientId === 'string' ? data.clientId : ''
  }
}

function normalizeSkill(raw: unknown): LibrarySkill {
  const data = (raw ?? {}) as Record<string, unknown>
  return {
    id: typeof data.id === 'number' ? data.id : 0,
    name: typeof data.name === 'string' ? data.name : '',
    description: typeof data.description === 'string' ? data.description : '',
    protocol: typeof data.protocol === 'string' ? data.protocol : '',
    folder: typeof data.folder === 'string' ? data.folder : '',
    content: typeof data.content === 'string' ? data.content : '',
    http: normalizeHttp(data.http),
    usedBy: typeof data.usedBy === 'number' ? data.usedBy : 0,
    isGlobal: data.isGlobal === true,
    origin: typeof data.origin === 'string' && data.origin ? data.origin : 'custom',
    packageId: typeof data.packageId === 'string' ? data.packageId : ''
  }
}

function normalizeParams(raw: unknown): LibraryParam[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => {
    const data = (item ?? {}) as Record<string, unknown>
    return {
      name: typeof data.name === 'string' ? data.name : '',
      paramType: typeof data.paramType === 'string' ? data.paramType : 'string',
      description: typeof data.description === 'string' ? data.description : '',
      isRequired: data.isRequired === true,
      enumValue: typeof data.enumValue === 'string' ? data.enumValue : '',
      defaultValue: typeof data.defaultValue === 'string' ? data.defaultValue : '',
      itemType: typeof data.itemType === 'string' ? data.itemType : '',
      children: normalizeParams(data.children)
    }
  })
}

function normalizeHttp(raw: unknown): LibraryHttpConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Record<string, unknown>
  const headers = Array.isArray(data.headers) ? data.headers : []
  return {
    url: typeof data.url === 'string' ? data.url : '',
    headers: headers.map((item) => {
      const header = (item ?? {}) as Record<string, unknown>
      return {
        key: typeof header.key === 'string' ? header.key : '',
        value: typeof header.value === 'string' ? header.value : ''
      }
    })
  }
}

function normalizeImport(raw: unknown): ImportSkillResult {
  const data = (raw ?? {}) as Record<string, unknown>
  const skill = normalizeSkill(data.skill)
  if (!skill.id) throw new Error('导入后没有返回技能编号')
  return {
    skill,
    fileCount: typeof data.fileCount === 'number' ? data.fileCount : 0
  }
}

function sanitizeFileName(name: string): string {
  const cleaned = name.trim().replace(/[\\/:*?"<>|]/g, '_')
  return cleaned || 'skill'
}
