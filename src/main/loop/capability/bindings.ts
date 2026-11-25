import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import type {
  AgentCapabilityState,
  BoundEntry,
  BoundEntryFile,
  BoundState,
  BoundConnectorFile,
  CapabilitiesFile,
  CapabilitySelection,
  CapabilityUsage,
  ConnectorConfig,
  SaveBindingsResult
} from '../../../shared/capability'
import { agentDir, agentsRoot, assertAgentId } from '../package/paths'
import { hashDir, hashFile } from './hash'
import { listLibrary, sourcePath } from './library'

/**
 * 智能体稳定目录里的绑定清单：agents/<agent-id>/capabilities.json。
 * 记录「从能力中心复制了什么、复制时原件的哈希」，副本本体在同目录的 tools/ skills/ connectors/。
 * 目录名只含包 id，更新包版本不会动这里，所以绑定与用户配置都留得住。
 */
type Kind = 'tools' | 'skills' | 'connectors'

const subDir: Record<Kind, string> = { tools: 'tools', skills: 'skills', connectors: 'connectors' }

function manifestFile(agentId: string): string {
  return join(agentDir(assertAgentId(agentId)), 'capabilities.json')
}

function emptyFile(agentId: string): CapabilitiesFile {
  return {
    version: 1,
    agent: { id: agentId.trim(), version: '' },
    bound: { tools: [], skills: [], connectors: [] },
    updatedAt: ''
  }
}

export function readBindings(agentId: string): CapabilitiesFile {
  const file = manifestFile(agentId)
  if (!existsSync(file)) return emptyFile(agentId)
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<CapabilitiesFile>
    const bound = parsed.bound
    return {
      version: 1,
      agent: {
        id: agentId.trim(),
        version: typeof parsed.agent?.version === 'string' ? parsed.agent.version : ''
      },
      bound: {
        tools: Array.isArray(bound?.tools) ? bound.tools.filter(isBound) : [],
        skills: Array.isArray(bound?.skills) ? bound.skills.filter(isBound) : [],
        connectors: Array.isArray(bound?.connectors)
          ? (bound.connectors.filter(isBound) as BoundConnectorFile[])
          : []
      },
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      predefinedTools: Array.isArray(parsed.predefinedTools)
        ? parsed.predefinedTools.map((item) => String(item).trim()).filter(Boolean)
        : undefined
    }
  } catch {
    // 清单损坏时按「没绑定」处理：副本文件还在，重新保存一次就会按勾选结果整理好。
    return emptyFile(agentId)
  }
}

/**
 * 保存绑定：把勾选的能力从能力中心复制进智能体目录，删掉没勾选的副本。
 * 副本被本地改过时先放进 .backup/<时间>/ 再覆盖；capabilities.json 最后写，中途失败不留半套清单。
 */
export function saveBindings(
  agentId: string,
  selection: CapabilitySelection,
  version = ''
): SaveBindingsResult {
  const id = assertAgentId(agentId)
  const previous = readBindings(id)
  const library = listLibrary()
  const now = new Date().toISOString()
  const result: SaveBindingsResult = { copied: 0, removed: 0, backedUp: 0 }
  const next: CapabilitiesFile = {
    version: 1,
    agent: { id, version },
    bound: { tools: [], skills: [], connectors: [] },
    updatedAt: now
  }
  if (Array.isArray(selection.predefinedTools)) {
    next.predefinedTools = unique(selection.predefinedTools)
  }

  for (const name of unique(selection.tools)) {
    const source = sourcePath('tools', name)
    if (!existsSync(source)) throw new Error(`能力中心里没有工具: ${name}`)
    const info = library.tools.find((item) => item.id === name)
    if (info?.error) throw new Error(`工具 ${name} 不可用: ${info.error}`)
    next.bound.tools.push({
      id: name,
      name: info?.name || name,
      description: info?.description || '',
      sourceHash: hashFile(source),
      copiedAt: now
    })
  }
  for (const name of unique(selection.skills)) {
    const source = sourcePath('skills', name)
    if (!existsSync(source)) throw new Error(`能力中心里没有技能: ${name}`)
    const info = library.skills.find((item) => item.id === name)
    if (info?.error) throw new Error(`技能 ${name} 不可用: ${info.error}`)
    next.bound.skills.push({
      id: name,
      name: info?.name || name,
      description: info?.description || '',
      sourceHash: hashDir(source),
      copiedAt: now
    })
  }
  const seen = new Set<string>()
  for (const choice of Array.isArray(selection.connectors) ? selection.connectors : []) {
    const name = (choice.id || '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const source = sourcePath('connectors', name)
    if (!existsSync(source)) throw new Error(`能力中心里没有连接器: ${name}`)
    const info = library.connectors.find((item) => item.id === name)
    if (info?.error) throw new Error(`连接器 ${name} 不可用: ${info.error}`)
    const tools = unique(choice.tools)
    next.bound.connectors.push({
      id: name,
      name: info?.name || name,
      description: info?.description || '',
      sourceHash: hashFile(source),
      copiedAt: now,
      // 一个工具都没勾 = 这个连接器不可用，按「全部启用」处理没意义，所以留空表示不限制。
      tools: tools.length > 0 ? tools : undefined
    })
  }

  const dir = agentDir(id)
  mkdirSync(dir, { recursive: true })
  const backupDir = join(dir, '.backup', now.replace(/[:.]/g, '-'))
  const backup = (relative: string): void => {
    const from = join(dir, relative)
    if (!existsSync(from)) return
    mkdirSync(join(backupDir, relative, '..'), { recursive: true })
    cpSync(from, join(backupDir, relative), { recursive: true })
    result.backedUp += 1
  }

  syncKind(
    dir,
    'tools',
    previous.bound.tools,
    next.bound.tools,
    (item) => `${item.id}.js`,
    false,
    backup,
    result
  )
  syncKind(
    dir,
    'skills',
    previous.bound.skills,
    next.bound.skills,
    (item) => item.id,
    true,
    backup,
    result
  )

  // 连接器副本 = 原件配置 + 这个智能体勾选的工具名单。
  for (const old of previous.bound.connectors) {
    if (seen.has(old.id)) continue
    const target = join(dir, 'connectors', `${old.id}.json`)
    if (!existsSync(target)) continue
    rmSync(target, { force: true })
    result.removed += 1
  }
  mkdirSync(join(dir, 'connectors'), { recursive: true })
  for (const item of next.bound.connectors) {
    const config = readConnectorConfig(sourcePath('connectors', item.id))
    const content = `${JSON.stringify({ ...config, tools: item.tools ?? config.tools }, null, 2)}\n`
    const target = join(dir, 'connectors', `${item.id}.json`)
    if (existsSync(target)) {
      const current = safeRead(target)
      if (current === content) continue
      const before = previous.bound.connectors.find((entry) => entry.id === item.id)
      // 副本内容不再是上次保存写出的那份 = 被本地改过，覆盖前留一份。
      if (
        before &&
        current &&
        current !== connectorContent(sourcePath('connectors', item.id), before.tools)
      ) {
        backup(`connectors/${item.id}.json`)
      }
    }
    writeFileSync(target, content, 'utf8')
    result.copied += 1
  }

  const file = manifestFile(id)
  writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), 'utf8')
  renameSync(`${file}.tmp`, file)
  return result
}

/** 删除智能体的稳定目录：卸载智能体时调用，副本与绑定清单一起清掉。 */
export function removeAgentData(agentId: string): void {
  rmSync(agentDir(assertAgentId(agentId)), { recursive: true, force: true })
}

/**
 * 某个智能体相对能力中心的状态：已绑定 / 原件或副本有变化 / 原件已移除。
 * 「没绑定」的条目不在这里——由配置页把能力中心列表减去已绑定的得到。
 */
export function agentCapabilityState(agentId: string): AgentCapabilityState {
  const id = assertAgentId(agentId)
  const dir = agentDir(id)
  const file = readBindings(id)
  const entry = (kind: Kind, item: BoundConnectorFile): BoundEntry => {
    const base = { id: item.id, name: item.name, description: item.description, tools: item.tools }
    const source = safeSource(kind, item.id)
    const copy = join(
      dir,
      subDir[kind],
      kind === 'tools' ? `${item.id}.js` : kind === 'connectors' ? `${item.id}.json` : item.id
    )
    if (!source || !existsSync(copy)) return { ...base, state: 'orphan' }
    let state: BoundState = 'changed'
    try {
      state = contentOf(source) === contentOf(copy) ? 'bound' : 'changed'
    } catch {
      state = 'changed'
    }
    return { ...base, state }
  }
  return {
    agentId: id,
    dir,
    exists: existsSync(dir),
    predefinedTools: file.predefinedTools,
    tools: file.bound.tools.map((item) => entry('tools', item)),
    skills: file.bound.skills.map((item) => entry('skills', item)),
    connectors: file.bound.connectors.map((item) => entry('connectors', item))
  }
}

/** 每个总目录原件被哪些智能体复制使用。扫各智能体目录的 capabilities.json。 */
export function listUsage(): CapabilityUsage[] {
  const usage = new Map<string, CapabilityUsage>()
  const add = (kind: Kind, id: string, agent: string): void => {
    const key = `${kind}:${id}`
    if (!usage.has(key)) usage.set(key, { kind, id, agents: [] })
    usage.get(key)?.agents.push(agent)
  }
  let agents: string[] = []
  try {
    agents = readdirSync(agentsRoot(), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    agents = []
  }
  for (const agent of agents) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(agent)) continue
    const file = readBindings(agent)
    for (const item of file.bound.tools) add('tools', item.id, agent)
    for (const item of file.bound.skills) add('skills', item.id, agent)
    for (const item of file.bound.connectors) add('connectors', item.id, agent)
  }
  return [...usage.values()]
}

// ---------- 内部 ----------

function syncKind(
  dir: string,
  kind: 'tools' | 'skills',
  previous: BoundEntryFile[],
  next: BoundEntryFile[],
  nameOf: (item: BoundEntryFile) => string,
  recursive: boolean,
  backup: (relative: string) => void,
  result: SaveBindingsResult
): void {
  const target = (item: BoundEntryFile) => join(dir, subDir[kind], nameOf(item))
  const want = new Set(next.map((item) => item.id))
  for (const old of previous) {
    if (want.has(old.id) || !existsSync(target(old))) continue
    rmSync(target(old), { recursive: true, force: true })
    result.removed += 1
  }
  for (const item of next) {
    const source = sourcePath(kind, item.id)
    const dest = target(item)
    if (existsSync(dest)) {
      const before = previous.find((entry) => entry.id === item.id)
      if (before && contentOf(source) === contentOf(dest)) continue
      // 副本与上次复制时的原件不一致 = 被本地改过，覆盖前留一份。
      if (before && before.sourceHash !== contentOf(dest)) backup(`${subDir[kind]}/${nameOf(item)}`)
    }
    mkdirSync(join(dir, subDir[kind]), { recursive: true })
    const tmp = `${dest}.copy-${process.pid}`
    rmSync(tmp, { recursive: true, force: true })
    if (recursive) cpSync(source, tmp, { recursive: true })
    else cpSync(source, tmp)
    rmSync(dest, { recursive: true, force: true })
    renameSync(tmp, dest)
    result.copied += 1
  }
}

function contentOf(path: string): string {
  return statIsDir(path) ? hashDir(path) : hashFile(path)
}

function statIsDir(path: string): boolean {
  return statSync(path).isDirectory()
}

function readConnectorConfig(file: string): ConnectorConfig {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  delete parsed.tools
  return parsed as unknown as ConnectorConfig
}

function connectorContent(file: string, tools: string[] | undefined): string {
  try {
    const config = readConnectorConfig(file)
    return `${JSON.stringify({ ...config, tools: tools ?? config.tools }, null, 2)}\n`
  } catch {
    return ''
  }
}

function safeSource(kind: Kind, id: string): string {
  try {
    return sourcePath(kind, id)
  } catch {
    return ''
  }
}

function safeRead(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function isBound(value: unknown): value is BoundEntryFile {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && item.id.trim() !== ''
}

function unique(list: unknown): string[] {
  const items = Array.isArray(list) ? list : []
  return [...new Set(items.map((item) => String(item).trim()).filter(Boolean))]
}
