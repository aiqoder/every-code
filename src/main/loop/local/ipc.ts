import { ipcMain, shell } from 'electron'
import type { ConnectorConfig, LocalKind } from '../../../shared/local'
import { mcpDir, skillsDir, toolsDir } from '../paths'
import { registerMcpAliases } from '../mcp/manager'
import { listLocalLibrary, migrateLegacyCapabilities } from './library'
import {
  ensureLocalMcp,
  readLocalMcp,
  removeLocalMcp,
  saveLocalMcp
} from './mcp'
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
