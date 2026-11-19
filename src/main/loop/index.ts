import { BrowserWindow, dialog, ipcMain, shell, type WebContents } from 'electron'
import type { LoopMessage } from '../../shared/loop'
import { dispatch } from './agent/dispatch'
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
import {
  clearInstalledEnv,
  installPackageFile,
  installedEnv,
  saveInstalledEnv,
  setInstalledRemoteId,
  uninstallInstalledPackage
} from './package/install'
import { listPackageViews } from './package/view'
import { migrateBuiltins } from './package/store'
import { userToolsDir } from './package/paths'
import { registerHttpProxy } from './proxy'
import { builtinToolNames, toolNotes } from './tool'

export function registerLoop(): void {
  // 先处理内置包：用户以前单独装过的 coding-agent 等要换成随软件自带的版本
  migrateBuiltins()
  ipcMain.handle('loop:dispatch', async (_event, message: LoopMessage) => dispatch(message))
  registerHttpProxy()
  ipcMain.handle('loop:list-inventory', async () => listInventory())
  ipcMain.handle('loop:get-workspace', () => getWorkspace())
  ipcMain.handle('loop:default-workspace', () => defaultWorkspace())
  ipcMain.handle('loop:list-workspace-entries', () => listWorkspaceEntries())
  ipcMain.handle('loop:set-workspace', (_event, path: string) => setWorkspace(path))
  ipcMain.handle('loop:set-workspace-name', (_event, path: string, name: string) =>
    setWorkspaceName(path, name)
  )
  ipcMain.handle('loop:clear-workspace', () => clearWorkspace())
  ipcMain.handle('loop:pick-directory', (event) => pickDirectory(event.sender))
  ipcMain.handle('loop:is-directory', (_event, path: string) => isDirectoryPath(path))
  ipcMain.handle('loop:list-agent-home', () => ({
    toolsDir: userToolsDir(),
    // 内置智能体由服务端硬编码，客户端只保留它的工具执行代码，不出现在智能体列表里。
    packages: listPackageViews().filter((item) => !item.builtin),
    toolNotes: toolNotes()
  }))
  ipcMain.handle('loop:install-package', async (event, filePath?: string) => {
    const target = await pickPackage(event.sender, filePath)
    if (!target) return null
    // 内置包的工具名不让新装的包占用，避免把自己的读文件/执行命令换掉。
    return installPackageFile(target, builtinToolNames())
  })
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
