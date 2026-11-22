import { ElectronAPI } from '@electron-toolkit/preload'
import type {
  LoopAgentHome,
  LoopInventory,
  LoopMessage,
  LoopPackage,
  LoopProxyFrame,
  McpCatalogResult,
  McpServerConfig,
  WorkspaceEntry
} from '../shared/loop'
import type { UpdateCheckResult, UpdateStatus } from '../shared/updater'
import type { LegacyScheduleRead } from '../shared/schedule'
import type {
  EditorContentSearch,
  EditorDefinitionResult,
  EditorDirEntry,
  EditorFileRead,
  EditorFileSearch,
  EditorFileWrite,
  EditorSearchOptions,
  EditorStat
} from '../shared/editor'

export interface DesktopApi {
  loop: {
    dispatch: (message: LoopMessage) => Promise<LoopMessage>
    startHttpProxy: (
      key: string,
      payload: { url: string; method: string; headers?: Record<string, string>; body?: string }
    ) => Promise<void>
    cancelHttpProxy: (key: string) => void
    onHttpProxyFrame: (
      cb: (key: string, frame: LoopProxyFrame | null, done: boolean) => void
    ) => () => void
    getWorkspace: () => Promise<string>
    defaultWorkspace: () => Promise<string>
    listWorkspaceEntries: () => Promise<WorkspaceEntry[]>
    setWorkspace: (path: string) => Promise<string>
    setWorkspaceName: (path: string, name: string) => Promise<WorkspaceEntry[]>
    clearWorkspace: () => Promise<void>
    pickDirectory: () => Promise<string>
    isDirectory: (path: string) => Promise<boolean>
    gitRemote: (path: string) => Promise<string>
    listInventory: () => Promise<LoopInventory>
    /** 把本机 MCP 配置交给主进程连接，返回各 Server 的工具目录/错误。 */
    mcpSync: (configs: McpServerConfig[], force?: boolean) => Promise<McpCatalogResult[]>
    listAgentHome: () => Promise<LoopAgentHome>
    installPackage: (filePath?: string, extraReserved?: string[]) => Promise<LoopPackage | null>
    uninstallPackage: (id: string) => Promise<void>
    getPackageEnv: (id: string) => Promise<Record<string, string>>
    savePackageEnv: (id: string, values: Record<string, string>) => Promise<LoopPackage>
    clearPackageEnv: (id: string) => Promise<LoopPackage>
    setPackageRemoteId: (id: string, remoteId: number) => Promise<LoopPackage>
    /** 保存选装的服务端预定义工具；不传 names 表示恢复默认名单。 */
    setPackagePredefinedTools: (id: string, names?: string[]) => Promise<LoopPackage>
    openToolsDir: () => Promise<void>
    /** 列出本机 Claude Code / OpenCode 的技能候选（source: 'claude' | 'opencode'）。 */
    listExternalSkills: (source: 'claude' | 'opencode') => Promise<unknown[]>
    /** 读取选中的外部技能目录文件，内容为 base64。 */
    readExternalSkill: (
      source: 'claude' | 'opencode',
      name: string
    ) => Promise<{ name: string; path: string; files: { relPath: string; base64: string }[] }>
  }
  files: {
    pathForFile: (file: File) => string
  }
  editor: {
    listDir: (root: string, rel: string) => Promise<EditorDirEntry[]>
    readFile: (root: string, rel: string) => Promise<EditorFileRead>
    writeFile: (root: string, rel: string, content: string) => Promise<EditorFileWrite>
    stat: (root: string, rel: string) => Promise<EditorStat>
    searchFiles: (root: string, query: string, limit?: number) => Promise<EditorFileSearch>
    searchContent: (
      root: string,
      query: string,
      options?: EditorSearchOptions
    ) => Promise<EditorContentSearch>
    definition: (
      root: string,
      rel: string,
      word: string,
      line?: number
    ) => Promise<EditorDefinitionResult>
    rootToken: (root: string) => Promise<string>
    openExternal: (root: string, rel: string) => Promise<{ ok: boolean; error?: string }>
    openInFolder: (root: string, rel: string) => Promise<{ ok: boolean; error?: string }>
  }
  schedule: {
    legacyTasks: () => Promise<LegacyScheduleRead>
  }
  updater: {
    version: () => Promise<string>
    check: () => Promise<UpdateCheckResult>
    download: () => Promise<boolean>
    install: () => Promise<void>
    onStatus: (cb: (status: UpdateStatus) => void) => () => void
  }
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: DesktopApi
  }
}
