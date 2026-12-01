import { BrowserWindow, app, dialog, ipcMain, shell, type WebContents } from 'electron'
import { hostname } from 'node:os'
import type { McpServerConfig } from '../../shared/loop'
import { syncMcpServers } from './mcp/manager'
import { gitRemoteOf } from './agent/git'
import {
  clearWorkspace,
  defaultWorkspace,
  getWorkspace,
  isDirectoryPath,
  listWorkspaceEntries,
  setWorkspace,
  setWorkspaceName
} from './agent/workspace'
import { listInventory } from './inventory'
import { startExecution, stopExecution, updateExecutionWorkspace } from './execution'
import { registerCapabilityIpc } from './capability/ipc'
import {
  clearInstalledEnv,
  installPackageFile,
  installedEnv,
  saveInstalledEnv,
  setInstalledRemoteId,
  uninstallInstalledPackage
} from './package/install'
import { listPackageViews } from './package/view'
import { archiveExists, packageArchive, writeArchive } from './package/export'
import { packagesRoot, userToolsDir } from './package/paths'
import { registerEditorIpc } from './editor'
import { registerGitIpc } from './git'
import { builtinToolNames, toolNotes } from './tool'
import { listExternalSkills, readExternalSkill } from './skill/external'
import {
  clearSessionKey,
  needsSessionMigration,
  readSession,
  writeSession
} from '../session'
import { ensureClientId } from './package/redact'

export function registerLoop(): void {
  registerSessionIpc()
  registerCapabilityIpc()
  registerEditorIpc()
  registerGitIpc()
  ipcMain.handle('loop:list-inventory', async () => listInventory())
  // 执行通道由主进程持有：渲染层只启停并订阅状态，不再自己开 WebSocket。
  ipcMain.handle('loop:execution-start', (_event, clientId?: unknown) =>
    startExecution(typeof clientId === 'string' ? clientId : '')
  )
  ipcMain.handle('loop:execution-stop', () => stopExecution())
  // 设备登记用：渲染层连接 /clients/ws 时上报本机名，控制端据此展示「哪台电脑」。
  ipcMain.handle('loop:hostname', () => hostname())
  // 渲染层从服务端拉到本机 MCP 配置后交给主进程连接；返回目录结果供回传服务端。
  ipcMain.handle('loop:mcp-sync', (_event, configs: McpServerConfig[], force?: boolean) =>
    syncMcpServers(Array.isArray(configs) ? configs : [], force === true)
  )
  ipcMain.handle('loop:get-workspace', () => getWorkspace())
  ipcMain.handle('loop:default-workspace', () => defaultWorkspace())
  ipcMain.handle('loop:list-workspace-entries', () => listWorkspaceEntries())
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
  ipcMain.handle('loop:list-agent-home', () => ({
    toolsDir: userToolsDir(),
    packages: listPackageViews(),
    toolNotes: toolNotes()
  }))
  ipcMain.handle(
    'loop:install-package',
    async (event, filePath?: string, extraReserved?: string[]) => {
      const target = await pickPackage(event.sender, filePath)
      if (!target) return null
      // 内置工具名与服务端全局工具库里的预定义工具名都不让新装的包占用：
      // 前者会换掉本机的读文件/执行命令，后者应当由全局工具库提供，而不是包自带同名工具。
      const reserved = new Set(builtinToolNames())
      for (const name of Array.isArray(extraReserved) ? extraReserved : []) {
        if (typeof name === 'string' && name.trim()) reserved.add(name.trim())
      }
      return installPackageFile(target, reserved)
    }
  )
  ipcMain.handle('loop:uninstall-package', (_event, id: string) => {
    uninstallInstalledPackage(typeof id === 'string' ? id : '')
  })
  ipcMain.handle('loop:package-env-get', (_event, id: string) => {
    return installedEnv(typeof id === 'string' ? id : '')
  })
  ipcMain.handle('loop:save-package-env', (_event, id: string, values: Record<string, unknown>) => {
    return saveInstalledEnv(typeof id === 'string' ? id : '', values || {})
  })
  ipcMain.handle('loop:clear-package-env', (_event, id: string) => {
    return clearInstalledEnv(typeof id === 'string' ? id : '')
  })
  ipcMain.handle('loop:set-package-remote', (_event, id: string, remoteId: number) => {
    return setInstalledRemoteId(typeof id === 'string' ? id : '', Number(remoteId))
  })
  ipcMain.handle('loop:open-tools-dir', async () => {
    const opened = await shell.openPath(userToolsDir())
    if (opened) throw new Error(opened)
  })
  ipcMain.handle('loop:open-packages-dir', async () => {
    const opened = await shell.openPath(packagesRoot())
    if (opened) throw new Error(opened)
  })
  // 「打包输出」：把已安装的包重新打成 <id>-<version>.cpk，写到用户选的目录。
  ipcMain.handle('loop:export-package', async (event, id: string) => {
    const trimmed = typeof id === 'string' ? id.trim() : ''
    if (!trimmed) return ''
    const win = BrowserWindow.fromWebContents(event.sender)
    const archive = packageArchive(trimmed)
    const dir = await pickExportDirectory(win)
    if (!dir) return ''
    if (archiveExists(dir, archive) && !(await confirmOverwrite(win, archive.file))) return ''
    return writeArchive(dir, archive)
  })
  // 从 Claude Code / OpenCode 导入技能：先列候选，选中后再读文件回渲染层。
  ipcMain.handle('loop:list-external-skills', (_event, source: string) =>
    listExternalSkills(source)
  )
  ipcMain.handle('loop:read-external-skill', (_event, source: string, name: string) =>
    readExternalSkill(source, name)
  )
}

async function pickDirectory(sender: WebContents): Promise<string> {
  const win = BrowserWindow.fromWebContents(sender)
  const options = {
    title: '选择文件夹',
    properties: ['openDirectory', 'createDirectory'] as 'openDirectory'[]
  }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return ''
  return result.filePaths[0]
}

async function pickPackage(sender: WebContents, filePath: string | undefined): Promise<string> {
  const given = typeof filePath === 'string' ? filePath.trim() : ''
  if (given) return given
  const win = BrowserWindow.fromWebContents(sender)
  const options = {
    title: '安装智能体插件',
    filters: [{ name: '智能体插件', extensions: ['cpk', 'agent'] }],
    properties: ['openFile'] as 'openFile'[]
  }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return ''
  return result.filePaths[0]
}

/** 「打包输出」的目录选择：默认停在系统下载目录，用户可以另选。 */
async function pickExportDirectory(win: BrowserWindow | null): Promise<string> {
  const options = {
    title: '选择打包输出目录',
    buttonLabel: '导出到此处',
    defaultPath: downloadsPath(),
    properties: ['openDirectory', 'createDirectory'] as 'openDirectory'[]
  }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return ''
  return result.filePaths[0]
}

function downloadsPath(): string {
  try {
    return app.getPath('downloads')
  } catch {
    return ''
  }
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

/** 输出目录里已有同名包时先问一句，避免悄悄覆盖用户上一份产物。 */
async function confirmOverwrite(win: BrowserWindow | null, file: string): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    buttons: ['覆盖', '取消'],
    defaultId: 0,
    cancelId: 1,
    message: `目录里已有 ${file}`,
    detail: '继续会覆盖同名文件。'
  }
  const result = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options)
  return result.response === 0
}
