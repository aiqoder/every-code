import { BrowserWindow, dialog, ipcMain, shell, type WebContents } from 'electron'
import type {
  CapabilityLibrary,
  CapabilitySelection,
  CapabilityUsage,
  ConnectorConfig,
  LocalAgentManifest
} from '../../../shared/capability'
import { builtinToolNames } from '../tool'
import { installStorePackage } from '../package/install'
import { agentDir, assertAgentId, capabilityDir } from '../package/paths'
import { agentCapabilityState, listUsage, removeAgentData, saveBindings } from './bindings'
import { isValidSlug } from './connector'
import {
  importConnector,
  importSkill,
  importTool,
  listLibrary,
  migrateLegacyUserTools,
  readConnector,
  removeCapability,
  saveConnector
} from './library'
import { resolveAgentRuntime } from './runtime'
import { syncLocalConnectors } from './sync'
import { listExternalSkills, resolveExternalSkillRoot } from '../skill/external'

/**
 * 能力中心的 IPC。三块数据各管各的：
 * - 总目录（library）：导入 / 移除，只复制原件；
 * - 绑定（bindings）：勾选保存，把原件复制进某个智能体目录；
 * - 运行时（runtime）：发起对话前算出这个智能体能用什么。
 */
export function registerCapabilityIpc(): void {
  try {
    migrateLegacyUserTools()
  } catch {
    // 迁移失败不影响启动，旧目录的文件原样留着。
  }

  ipcMain.handle('cap:library', async (_event, force?: boolean) => {
    const library = await syncLocalConnectors(force === true)
    const usage = listUsage()
    return { library, usage } satisfies { library: CapabilityLibrary; usage: CapabilityUsage[] }
  })
  ipcMain.handle('cap:state', (_event, agentId: string) => agentCapabilityState(String(agentId || '')))
  ipcMain.handle('cap:save', (_event, agentId: string, selection: CapabilitySelection, version?: string) =>
    saveBindings(String(agentId || ''), selection || { tools: [], skills: [], connectors: [] }, typeof version === 'string' ? version : '')
  )
  ipcMain.handle('cap:resolve', async (_event, agentId: string) => {
    const id = assertAgentId(String(agentId || ''))
    const library = await syncLocalConnectors()
    return resolveAgentRuntime(id, library.catalogs) satisfies LocalAgentManifest
  })

  // 导入：没给路径就弹选择框。
  ipcMain.handle('cap:import-tool', async (event, filePath?: string, id?: string) => {
    const source = typeof filePath === 'string' && filePath.trim() ? filePath : await pickFile(event.sender, [{ name: '工具', extensions: ['js'] }])
    if (!source) return null
    return importTool(source, typeof id === 'string' ? id : '')
  })
  ipcMain.handle('cap:import-skill', async (event, path?: string, id?: string) => {
    const source = typeof path === 'string' && path.trim() ? path : await pickFile(event.sender, [{ name: '技能包', extensions: ['zip'] }])
    if (!source) return null
    return importSkill(source, typeof id === 'string' ? id : '')
  })
  ipcMain.handle('cap:import-skill-dir', async (event, path?: string, id?: string) => {
    const source = typeof path === 'string' && path.trim() ? path : await pickDirectory(event.sender)
    if (!source) return null
    return importSkill(source, typeof id === 'string' ? id : '')
  })
  // 从本机已有的技能生态导入：先列候选，选中的目录直接复制进能力中心。
  ipcMain.handle('cap:list-external-skills', (_event, source?: string) =>
    listExternalSkills(source)
  )
  ipcMain.handle('cap:import-external-skill', (_event, source: string, name: string) =>
    importSkill(resolveExternalSkillRoot(source, String(name || '')), '')
  )
  ipcMain.handle('cap:import-connector', async (event, input?: string | Record<string, unknown>, slug?: string) => {    const id = typeof slug === 'string' ? slug : ''
    let name: string
    if (input && typeof input === 'object') {
      name = importConnector(input as Record<string, unknown>, id)
    } else {
      const source = typeof input === 'string' && input.trim() ? input : await pickFile(event.sender, [{ name: '连接器', extensions: ['json'] }])
      if (!source) return null
      name = importConnector(source, id)
    }
    return listLibrary().connectors.find((item) => item.id === name) ?? null
  })
  ipcMain.handle('cap:save-connector', (_event, slug: string, config: ConnectorConfig) => {
    const name = String(slug || '').trim()
    if (!isValidSlug(name)) throw new Error(`连接器标识无效: ${name}`)
    saveConnector(name, config)
    return readConnector(name)
  })
  ipcMain.handle('cap:remove', (_event, kind: 'tools' | 'skills' | 'connectors', id: string) => {
    removeCapability(kind, String(id || ''))
  })
  ipcMain.handle('cap:read-connector', (_event, slug: string) => readConnector(String(slug || '')))

  ipcMain.handle('cap:open-agent-dir', async (_event, agentId: string) => {
    const opened = await shell.openPath(agentDir(assertAgentId(String(agentId || ''))))
    if (opened) throw new Error(opened)
  })
  ipcMain.handle('cap:open-capability-dir', async (_event, kind: 'tools' | 'skills' | 'connectors') => {
    const opened = await shell.openPath(capabilityDir(kind))
    if (opened) throw new Error(opened)
  })
  ipcMain.handle('cap:remove-agent-data', (_event, agentId: string) => {
    removeAgentData(String(agentId || ''))
  })

  // 商店安装：渲染层下载好 .cpk（base64）后交给主进程校验并安装。
  ipcMain.handle('cap:install-store', (_event, base64: string, sha256: string) => {
    const data = Buffer.from(String(base64 || ''), 'base64')
    return installStorePackage(data, String(sha256 || ''), builtinToolNames())
  })
}

async function pickFile(sender: WebContents, filters: Electron.FileFilter[]): Promise<string> {
  const win = BrowserWindow.fromWebContents(sender)
  const options = { title: '选择文件', properties: ['openFile'] as ('openFile' | 'openDirectory')[], filters }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return ''
  return result.filePaths[0]
}

async function pickDirectory(sender: WebContents): Promise<string> {
  const win = BrowserWindow.fromWebContents(sender)
  const options = { title: '选择技能文件夹', properties: ['openDirectory'] as ('openFile' | 'openDirectory')[] }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return ''
  return result.filePaths[0]
}
