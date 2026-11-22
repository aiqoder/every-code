import { BrowserWindow, dialog, ipcMain, shell, type WebContents } from 'electron'
import type { LoopMessage, McpServerConfig } from '../../shared/loop'
import { dispatch } from './agent/dispatch'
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
import {
  clearInstalledEnv,
  installPackageFile,
  installedEnv,
  saveInstalledEnv,
  setInstalledPredefinedTools,
  setInstalledRemoteId,
  uninstallInstalledPackage
} from './package/install'
import { listPackageViews } from './package/view'
import { userToolsDir } from './package/paths'
import { registerHttpProxy } from './proxy'
import { registerEditorIpc } from './editor'
import { builtinToolNames, toolNotes } from './tool'
import { listExternalSkills, readExternalSkill } from './skill/external'

export function registerLoop(): void {
  ipcMain.handle('loop:dispatch', async (_event, message: LoopMessage) => dispatch(message))
  registerHttpProxy()
  registerEditorIpc()
  ipcMain.handle('loop:list-inventory', async () => listInventory())
  // 渲染层从服务端拉到本机 MCP 配置后交给主进程连接；返回目录结果供回传服务端。
  ipcMain.handle('loop:mcp-sync', (_event, configs: McpServerConfig[], force?: boolean) =>
    syncMcpServers(Array.isArray(configs) ? configs : [], force === true)
  )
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
      // 内置工具名 + 服务端预定义工具名都不让新装的包占用：
      // 前者会换掉本机的读文件/执行命令，后者应当通过「选装」而不是自带同名工具。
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
  ipcMain.handle('loop:set-package-predefined', (_event, id: string, names?: string[]) => {
    // 传 null/undefined 表示恢复默认（按 manifest 或服务端默认名单）；
    // 传空数组表示一个都不装，两者不能混。
    const list = Array.isArray(names) ? names.filter((n) => typeof n === 'string') : undefined
    return setInstalledPredefinedTools(typeof id === 'string' ? id : '', list)
  })
  ipcMain.handle('loop:open-tools-dir', async () => {
    const opened = await shell.openPath(userToolsDir())
    if (opened) throw new Error(opened)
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
