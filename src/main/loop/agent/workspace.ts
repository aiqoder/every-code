import { app } from 'electron'
import { basename, join, resolve } from 'path'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { pinyin } from 'pinyin-pro'
import type { WorkspaceEntry, WorkspaceProject } from '../../../shared/loop'
import { defaultWorkspaceDirName } from '../../channel'

const fileName = 'loop-workspace.json'

function stateFile(): string {
  return join(app.getPath('userData'), fileName)
}

let root = ''
let history: string[] = []
/** 用户给目录起的名字，key 为绝对路径。没有记录时用文件夹名。 */
let names: Record<string, string> = {}

function load(): void {
  try {
    const raw = readFileSync(stateFile(), 'utf8')
    const parsed = JSON.parse(raw) as {
      root?: string
      history?: string[]
      names?: Record<string, string>
    }
    root = (parsed.root || '').trim()
    history = Array.isArray(parsed.history) ? parsed.history.filter((p) => p.trim()) : []
    names = parsed.names && typeof parsed.names === 'object' ? { ...parsed.names } : {}
  } catch {
    root = ''
    history = []
    names = {}
  }
}

function persist(): void {
  const file = stateFile()
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify({ root, history, names }), 'utf8')
}

/** 记录历史目录：去重并置顶。 */
function recordHistory(abs: string): void {
  history = [abs, ...history.filter((item) => item !== abs)]
}

/**
 * 新项目的容器目录（开发版用单独的目录）。
 *
 * 它只用来放一个个项目文件夹，本身不再作为工作目录暴露给用户：界面上看不到它，
 * 也不会被登记成某个空间下的目录。
 */
export function defaultWorkspace(): string {
  return resolve(join(app.getPath('home'), defaultWorkspaceDirName()))
}

export function getWorkspace(): string {
  if (!root && !history.length) load()
  if (root) return root
  // 还没进入过任何项目：先落到容器目录（只用于兜底，不会出现在界面里）。
  root = defaultWorkspace()
  mkdirSync(root, { recursive: true })
  recordHistory(root)
  persist()
  return root
}

/** 设置工作目录。目录必须已经存在——不替用户凭空创建，否则删掉的项目重启后会被“复活”。 */
export function setWorkspace(input: string): string {
  const trimmed = (input || '').trim()
  if (!trimmed) {
    throw new Error('工作目录路径不能为空')
  }
  const abs = resolve(trimmed)
  if (!existsSync(abs)) {
    throw new Error('目录不存在或已被删除')
  }
  if (!statSync(abs).isDirectory()) {
    throw new Error('选择的路径不是文件夹')
  }
  if (!history.length) load()
  root = abs
  recordHistory(abs)
  persist()
  return root
}

/** 全部历史选择过的目录（含当前，按最近使用排序）。 */
export function listWorkspaces(): string[] {
  if (!root && !history.length) load()
  if (root && !history.includes(root)) recordHistory(root)
  return [...history]
}

/**
 * 全部历史目录及其显示名。
 *
 * 容器根目录不返回：它只是新项目的存放位置，不参与界面展示，也不该被当成
 * 一个可以继续写东西的工作目录。
 */
export function listWorkspaceEntries(): WorkspaceEntry[] {
  const fallback = defaultWorkspace()
  return listWorkspaces()
    .filter((path) => path !== fallback)
    .map((path) => ({ path, name: names[path] || '' }))
}

/**
 * 彻底忘掉一个历史目录：从最近使用列表和显示名里删掉。
 *
 * 只从侧栏移除不够——下一次启动时旧目录还会被当成「历史项目」导入回来，
 * 所以移除项目时必须同时调用这里。
 */
export function forgetWorkspace(input: string): WorkspaceEntry[] {
  const trimmed = (input || '').trim()
  if (!trimmed) return listWorkspaceEntries()
  const abs = resolve(trimmed)
  if (!history.length) load()
  history = history.filter((item) => item !== abs)
  delete names[abs]
  if (root === abs) root = history[0] || ''
  persist()
  return listWorkspaceEntries()
}

/** 保存目录的显示名。名字等于文件夹名或为空时清除自定义名称。 */
export function setWorkspaceName(input: string, name: string): WorkspaceEntry[] {
  const trimmed = (input || '').trim()
  if (!trimmed) throw new Error('工作目录路径不能为空')
  const abs = resolve(trimmed)
  if (existsSync(abs) && !statSync(abs).isDirectory()) {
    throw new Error('选择的路径不是文件夹')
  }
  if (!history.length) load()
  recordHistory(abs)
  const value = (name || '').trim()
  if (!value || value === basename(abs)) delete names[abs]
  else names[abs] = value
  persist()
  return listWorkspaceEntries()
}

/** 拖动/选择进来的路径是否为文件夹。 */
export function isDirectoryPath(input: string): boolean {
  const trimmed = (input || '').trim()
  if (!trimmed) return false
  try {
    return statSync(resolve(trimmed)).isDirectory()
  } catch {
    return false
  }
}

function isDirEmpty(abs: string): boolean {
  try {
    return readdirSync(abs).length === 0
  } catch {
    return false
  }
}

/** 项目文件夹名里 slug 部分的长度上限：太长在侧栏只剩省略号，路径也难看。 */
const SLUG_MAX = 24

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 把标题转成英文 slug：中文转拼音（不带声调），其余非字母数字一律当中划线。
 *
 * 用拼音而不是直接丢中文，是因为用户要的是「英文目录名」——文件夹名要能
 * 直接敲进终端、能进 URL、跨平台不乱码；中文标题的真实含义由显示名保留。
 */
export function projectSlug(title: string): string {
  const text = String(title || '').trim()
  if (!text) return ''
  const tokens: string[] = []
  // 中英文分段处理：中文整段转拼音（逐字），英文/数字整词保留，
  // 否则 pinyin-pro 会把 "Water" 拆成 w-a-t-e-r。
  for (const part of text.split(/([\u3400-\u9fff\uf900-\ufaff]+)/)) {
    if (!part) continue
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(part)) {
      tokens.push(...pinyin(part, { toneType: 'none', type: 'array' }).map((item) => String(item)))
    } else {
      tokens.push(...(part.match(/[a-zA-Z0-9]+/g) || []))
    }
  }
  const slug = tokens
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  // 按单词边界截断，别把单词切一半。
  let picked = ''
  for (const word of slug.split('-').filter(Boolean)) {
    const next = picked ? `${picked}-${word}` : word
    if (next.length > SLUG_MAX) break
    picked = next
  }
  return picked || slug.slice(0, SLUG_MAX)
}

/**
 * 由会话标题生成项目文件夹名：`20261208-1530-bang-wo-ji-zhang`。
 *
 * 时间戳打头有两个好处：目录按创建顺序天然排好，同名需求也不会互相抢占。
 * 同一分钟内撞名时由 createProject 追加 -2、-3。
 */
export function projectFolderName(title: string, at: Date = new Date()): string {
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`
  const slug = projectSlug(title)
  return slug ? `${stamp}-${slug}` : `${stamp}-project`
}

/** 侧栏显示名用原始标题：文件夹是英文的，界面还是说人话。 */
function displayTitle(title: string): string {
  const line = String(title || '')
    .split(/\r?\n/)[0]
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(line)
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : line
}

/**
 * 在容器目录下新建一个可用的项目文件夹（时间戳 + slug，重名加序号）。
 *
 * 直接 mkdir：并发或已有同名目录时由文件系统裁决，不会两个调用拿到同一个名字。
 * 上一轮失败留下的同名空目录直接复用，别堆出 -2、-3。
 */
function reserveProjectFolder(base: string): { name: string; abs: string } {
  const root = defaultWorkspace()
  mkdirSync(root, { recursive: true })
  for (let index = 0; index < 1000; index += 1) {
    const name = index === 0 ? base : `${base}-${index + 1}`
    const abs = join(root, name)
    try {
      mkdirSync(abs)
      return { name, abs }
    } catch {
      if (isDirectoryPath(abs) && isDirEmpty(abs)) return { name, abs }
    }
  }
  const name = `${base}-${Date.now().toString(36)}`
  const abs = join(root, name)
  mkdirSync(abs)
  return { name, abs }
}

/** 把目录登记成「当前空间下的项目」，记历史与显示名。 */
function registerProject(abs: string, name: string, shown: string): WorkspaceProject {
  if (!history.length) load()
  recordHistory(abs)
  names[abs] = shown
  persist()
  return { path: abs, name, displayName: shown }
}

/**
 * 在容器目录下新建一个项目文件夹。
 *
 * 用户不需要理解「选工作目录」：聊天时按第一条消息自动建一个项目。
 * 文件夹名是「时间戳 + 英文 slug」，同时把原标题记成显示名，
 * 界面里看到的还是用户自己那句话。
 * 重名时加序号；如果是上一轮失败留下的同名空目录，直接复用，别堆出 “-2”“-3”。
 *
 * 不负责克隆：带 Git 地址时由调用方先 cloneRepository，再用 registerProjectPath
 * 登记克隆出来的目录。
 */
export function createProject(title: string): WorkspaceProject {
  const base = projectFolderName(title)
  const shown = displayTitle(title) || base
  const { name, abs } = reserveProjectFolder(base)
  return registerProject(abs, name, shown)
}

/**
 * 为「克隆仓库」预留项目文件夹：目录建在作品根下，但保持为空，
 * 交给 git clone 落盘（clone 允许目标存在但必须为空）。目录先不登记，
 * 克隆成功后再用 registerProjectPath 记历史，失败时无需回滚登记。
 */
export function prepareProjectPath(title: string): WorkspaceProject {
  const base = projectFolderName(title)
  const { name, abs } = reserveProjectFolder(base)
  return { path: abs, name, displayName: '' }
}

/** 把已经存在于磁盘上的目录登记成项目（克隆成功后调用）。 */
export function registerProjectPath(abs: string, shownName?: string): WorkspaceProject {
  const target = resolve(abs)
  const name = basename(target)
  const shown = (shownName || '').trim() || displayTitle(name) || name
  return registerProject(target, name, shown)
}

/** 清空工作目录选择，回到未选择状态。 */
export function clearWorkspace(): void {
  root = ''
  persist()
}
