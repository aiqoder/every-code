import { createHash } from 'node:crypto'
import { dialog, ipcMain, shell } from 'electron'
import type { ConnectorConfig, LocalKind } from '../../../shared/local'
import { mcpDir, skillsDir, toolsDir } from '../paths'
import { registerMcpAliases } from '../mcp/manager'
import { clearAgentConfig, mergeAgentConfig, readAgentConfig } from './agentConfig'
import {
  getAgentPackage,
  installAgentPackage,
  installAgentPackageFromFile,
  readPackageIcon,
  listAgentPackages,
  uninstallAgentPackage
} from './agentPackage'
import { listLocalLibrary, migrateLegacyCapabilities } from './library'
import { ensureLocalMcp, readLocalMcp, removeLocalMcp, saveLocalMcp } from './mcp'
import { removeLocalSkill } from './skills'
import { removeLocalTool } from './tools'

/**
 * 本机能力目录的 IPC：只读写磁盘，不碰服务端。
 * 服务端投影由渲染层拿到数据后走 SDK 完成。
 */
export function registerLocalIpc(): void {
  migrateLegacyCapabilities()

  ipcMain.handle('local:library', () => listLocalLibrary())
  ipcMain.handle('local:sync-mcp', (_event, force?: boolean) => ensureLocalMcp(force === true))
  ipcMain.handle('local:read-mcp', (_event, slug: string) => readLocalMcp(String(slug || '')))
  ipcMain.handle('local:save-mcp', (_event, slug: string, config: ConnectorConfig) =>
    saveLocalMcp(String(slug || ''), config)
  )
  ipcMain.handle('local:remove', (_event, kind: LocalKind, id: string) => {
    removeLocal(kind, String(id || ''))
  })
  ipcMain.handle('local:open-dir', async (_event, kind: LocalKind) => {
    const dir = dirOf(kind)
    const opened = await shell.openPath(dir)
    if (opened) throw new Error(opened)
  })
  // 服务端按自己的规则派生 slug，回调时要用它找回本机连接。
  ipcMain.handle('local:save-aliases', (_event, pairs?: Record<string, string>) => {
    registerMcpAliases(pairs && typeof pairs === 'object' ? pairs : {})
  })
  ipcMain.handle('local:install-package', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择智能体安装包',
      properties: ['openFile'],
      filters: [{ name: '智能体安装包', extensions: ['cpk', 'agent', 'zip'] }]
    })
    const file = picked.filePaths[0]
    if (picked.canceled || !file) return null
    return installAgentPackageFromFile(file)
  })
  // 商店/拖入安装：渲染层已经拿到文件路径或字节，不再弹系统选择框。
  ipcMain.handle('local:install-package-file', (_event, file: string) =>
    installAgentPackageFromFile(String(file || ''))
  )
  ipcMain.handle(
    'local:install-package-bytes',
    (_event, base64: string, source: string, sha256?: string) => {
      const buffer = Buffer.from(String(base64 || ''), 'base64')
      if (!buffer.length) throw new Error('安装包内容为空')
      const expected = String(sha256 || '')
        .trim()
        .toLowerCase()
      if (expected) {
        const actual = createHash('sha256').update(buffer).digest('hex')
        if (actual !== expected) throw new Error('安装包校验失败：sha256 与商店记录不一致')
      }
      return installAgentPackage(buffer, String(source || 'store.cpk'))
    }
  )
  ipcMain.handle('local:list-packages', () => listAgentPackages())
  ipcMain.handle('local:uninstall-package', (_event, id: string) =>
    uninstallAgentPackage(String(id || ''))
  )
  // 包自带配置界面（ecpkg iframe）只能通过这三条读写自己的配置。
  ipcMain.handle('local:package-get', (_event, id: string) => getAgentPackage(String(id || '')))
  // 包自带图标：渲染层上传给服务端当智能体头像。
  ipcMain.handle('local:package-icon', (_event, id: string) => readPackageIcon(String(id || '')))
  ipcMain.handle('local:package-env', (_event, id: string) => readAgentConfig(String(id || '')))
  ipcMain.handle('local:package-env-set', (_event, id: string, values?: Record<string, unknown>) =>
    mergeAgentConfig(String(id || ''), values && typeof values === 'object' ? values : {})
  )
  ipcMain.handle('local:package-env-clear', (_event, id: string) =>
    clearAgentConfig(String(id || ''))
  )
}

function removeLocal(kind: LocalKind, id: string): void {
  if (kind === 'tools') return removeLocalTool(id)
  if (kind === 'skills') return removeLocalSkill(id)
  if (kind === 'mcp') return removeLocalMcp(id)
  throw new Error(`未知能力类型: ${String(kind)}`)
}

function dirOf(kind: LocalKind): string {
  if (kind === 'tools') return toolsDir()
  if (kind === 'skills') return skillsDir()
  if (kind === 'mcp') return mcpDir()
  throw new Error(`未知能力类型: ${String(kind)}`)
}
