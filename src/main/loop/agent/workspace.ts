import { app } from 'electron'
import { basename, join, resolve } from 'path'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import type { WorkspaceEntry } from '../../../shared/loop'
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

/** 从未选择过工作目录时使用的系统默认目录。开发版用单独的目录，不与正式版混在一起。 */
export function defaultWorkspace(): string {
  return resolve(join(app.getPath('home'), defaultWorkspaceDirName()))
}

export function getWorkspace(): string {
  if (!root && !history.length) load()
  if (root) return root
  // 从未选择工作目录时，返回并启用系统默认目录
  root = defaultWorkspace()
  mkdirSync(root, { recursive: true })
  recordHistory(root)
  persist()
  return root
}

/** 设置工作目录。相对路径按当前目录解析，目录不存在时创建。 */
export function setWorkspace(input: string): string {
  const trimmed = (input || '').trim()
  if (!trimmed) {
    throw new Error('工作目录路径不能为空')
  }
  const abs = resolve(trimmed)
  if (existsSync(abs) && !statSync(abs).isDirectory()) {
    throw new Error('选择的路径不是文件夹')
  }
  mkdirSync(abs, { recursive: true })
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

/** 全部历史目录及其显示名，默认目录始终排在最前。 */
export function listWorkspaceEntries(): WorkspaceEntry[] {
  const fallback = defaultWorkspace()
  const paths = listWorkspaces().filter((path) => path !== fallback)
  return [fallback, ...paths].map((path) => ({ path, name: names[path] || '' }))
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

/** 拖入的路径是否为文件夹。 */
export function isDirectoryPath(input: string): boolean {
  const trimmed = (input || '').trim()
  if (!trimmed) return false
  try {
    return statSync(resolve(trimmed)).isDirectory()
  } catch {
    return false
  }
}

/** 清空工作目录选择，回到未选择状态。 */
export function clearWorkspace(): void {
  root = ''
  persist()
}
