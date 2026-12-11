import { dialog, ipcMain, type WebContents } from 'electron'
import { hostname } from 'node:os'
import { rmdirSync } from 'node:fs'
import {
  clearWorkspace,
  createProject,
  defaultWorkspace,
  getWorkspace,
  isDirectoryPath,
  listWorkspaceEntries,
  forgetWorkspace,
  prepareProjectPath,
  registerProjectPath,
  setWorkspace,
  setWorkspaceName
} from './agent/workspace'
import { gitRemoteOf } from './agent/git'
import { cloneRepository, ensureRepo } from './git/repo'
import type { WorkspaceProject } from '../../shared/loop'
import { startExecution, stopExecution, updateExecutionWorkspace } from './execution'
import { registerLocalIpc } from './local/ipc'
import { registerEditorIpc } from './editor'
import { registerGitIpc } from './git'
import { clearSessionKey, needsSessionMigration, readSession, writeSession } from '../session'
import { ensureClientId } from './client'

export function registerLoop(): void {
  registerSessionIpc()
  registerLocalIpc()
  registerEditorIpc()
  registerGitIpc()
  // 执行通道由主进程持有：渲染层只启停并订阅状态，不再自己开 WebSocket。
  ipcMain.handle('loop:execution-start', (_event, clientId?: unknown) =>
    startExecution(typeof clientId === 'string' ? clientId : '')
  )
  ipcMain.handle('loop:execution-stop', () => stopExecution())
  // 设备登记用：渲染层连接 /clients/ws 时上报本机名，控制端据此展示「哪台电脑」。
  ipcMain.handle('loop:hostname', () => hostname())
  ipcMain.handle('loop:get-workspace', () => getWorkspace())
  ipcMain.handle('loop:default-workspace', () => defaultWorkspace())
  ipcMain.handle('loop:list-workspace-entries', () => listWorkspaceEntries())
  ipcMain.handle('loop:forget-workspace', (_event, path: string) => forgetWorkspace(path))
  /**
   * 聊天时按第一条消息自动建项目。建完顺手 git init，本机没装 git 就跳过，
   * 不阻塞返回：项目能不能用和有没有版本历史是两件事。
   */
  ipcMain.handle('loop:create-project', (_event, title?: unknown) => {
    const project = createProject(typeof title === 'string' ? title : '')
    void ensureRepo(project.path)
    return project
  })
  /**
   * 新建项目弹窗：在作品根下按项目名建目录并克隆 Git 地址。
   *
   * 克隆失败会清掉预留的目录与历史记录，把 git 的原文原样回传；
   * 不带地址时退化成「建空目录 + git init」，和第一条消息自动建项目一致。
   */
  ipcMain.handle(
    'loop:clone-project',
    async (
      _event,
      options?: { name?: unknown; gitUrl?: unknown }
    ): Promise<{ ok: boolean; project?: WorkspaceProject; error?: string }> => {
      const name = typeof options?.name === 'string' ? options.name.trim() : ''
      const url = typeof options?.gitUrl === 'string' ? options.gitUrl.trim() : ''
      if (!name) return { ok: false, error: '请填写项目名称' }
      if (!url) {
        const project = createProject(name)
        void ensureRepo(project.path)
        return { ok: true, project }
      }
      const project = prepareProjectPath(name)
      try {
        const result = await cloneRepository(url, project.path)
        if (!result.ok) {
          discardPreparedProject(project.path)
          return { ok: false, error: result.error || '克隆失败' }
        }
        const registered = registerProjectPath(project.path, name)
        return { ok: true, project: registered }
      } catch (err) {
        discardPreparedProject(project.path)
        return { ok: false, error: err instanceof Error ? err.message : '克隆失败' }
      }
    }
  )
  ipcMain.handle('loop:set-workspace', (_event, path: string) => {
    const next = setWorkspace(path)
    updateExecutionWorkspace(next)
    return next
  })
  ipcMain.handle('loop:set-workspace-name', (_event, path: string, name: string) =>
    setWorkspaceName(path, name)
  )
  ipcMain.handle('loop:clear-workspace', () => {
    clearWorkspace()
    updateExecutionWorkspace(getWorkspace())
  })
  ipcMain.handle('loop:pick-directory', (event) => pickDirectory(event.sender))
  ipcMain.handle('loop:is-directory', (_event, path: string) => isDirectoryPath(path))
  ipcMain.handle('loop:git-remote', (_event, path: string) => gitRemoteOf(path))
}

/**
 * 克隆失败时收回预留目录：从历史里忘掉，目录空了就顺手删掉。
 * 克隆可能已经写进去一部分文件，那时保留目录（里面有内容），只取消登记。
 */
function discardPreparedProject(path: string): void {
  forgetWorkspace(path)
  try {
    rmdirSync(path)
  } catch {
    // 非空或已不存在：保留磁盘内容，交给用户处理。
  }
}

async function pickDirectory(_sender: WebContents): Promise<string> {
  const options = {
    title: '选择文件夹',
    properties: ['openDirectory', 'createDirectory'] as 'openDirectory'[]
  }
  const result = await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return ''
  return result.filePaths[0]
}

/** 登录态：以前在渲染层 localStorage，现在统一落 <数据根>/session.json。 */
function registerSessionIpc(): void {
  ipcMain.handle('session:read', () => ({ ...readSession(), legacy: needsSessionMigration() }))
  ipcMain.handle('session:write', (_event, values: { apiBase?: unknown; apiKey?: unknown }) =>
    writeSession(values || {})
  )
  ipcMain.handle('session:clear', () => clearSessionKey())
  // 本机 clientId 的权威副本也在磁盘，渲染层启动时同步一次。
  ipcMain.handle('session:client-id', (_event, legacy?: unknown) =>
    ensureClientId(typeof legacy === 'string' ? legacy : '')
  )
}
