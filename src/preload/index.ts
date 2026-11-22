import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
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

const api = {
  loop: {
    dispatch: (message: LoopMessage): Promise<LoopMessage> =>
      ipcRenderer.invoke('loop:dispatch', message),
    /**
     * 代发一次隧道 HTTP 请求。帧经 onHttpProxyFrame 逐条回传，
     * done 为 true 时表示本次调用结束。返回 promise 只表示请求已开始。
     */
    startHttpProxy: (
      key: string,
      payload: { url: string; method: string; headers?: Record<string, string>; body?: string }
    ): Promise<void> => ipcRenderer.invoke('loop:http-proxy-start', key, payload),
    cancelHttpProxy: (key: string): void => ipcRenderer.send('loop:http-proxy-cancel', key),
    onHttpProxyFrame: (
      cb: (key: string, frame: LoopProxyFrame | null, done: boolean) => void
    ): (() => void) => {
      const listener = (
        _event: IpcRendererEvent,
        key: string,
        frame: LoopProxyFrame | null,
        done: boolean
      ): void => {
        cb(key, frame, done)
      }
      ipcRenderer.on('loop:http-proxy-frame', listener)
      return () => {
        ipcRenderer.removeListener('loop:http-proxy-frame', listener)
      }
    },
    getWorkspace: (): Promise<string> => ipcRenderer.invoke('loop:get-workspace'),
    defaultWorkspace: (): Promise<string> => ipcRenderer.invoke('loop:default-workspace'),
    listWorkspaceEntries: (): Promise<WorkspaceEntry[]> =>
      ipcRenderer.invoke('loop:list-workspace-entries'),
    setWorkspace: (path: string): Promise<string> => ipcRenderer.invoke('loop:set-workspace', path),
    setWorkspaceName: (path: string, name: string): Promise<WorkspaceEntry[]> =>
      ipcRenderer.invoke('loop:set-workspace-name', path, name),
    clearWorkspace: (): Promise<void> => ipcRenderer.invoke('loop:clear-workspace'),
    pickDirectory: (): Promise<string> => ipcRenderer.invoke('loop:pick-directory'),
    isDirectory: (path: string): Promise<boolean> => ipcRenderer.invoke('loop:is-directory', path),
    /** 目录的 Git 远端地址；没装 git 或不是仓库时返回空串。 */
    gitRemote: (path: string): Promise<string> => ipcRenderer.invoke('loop:git-remote', path),
    listInventory: (): Promise<LoopInventory> => ipcRenderer.invoke('loop:list-inventory'),
    mcpSync: (configs: McpServerConfig[], force?: boolean): Promise<McpCatalogResult[]> =>
      ipcRenderer.invoke('loop:mcp-sync', configs, force === true),
    listAgentHome: (): Promise<LoopAgentHome> => ipcRenderer.invoke('loop:list-agent-home'),
    installPackage: (filePath?: string, extraReserved?: string[]): Promise<LoopPackage | null> =>
      ipcRenderer.invoke('loop:install-package', filePath, extraReserved),
    uninstallPackage: (id: string): Promise<void> =>
      ipcRenderer.invoke('loop:uninstall-package', id),
    getPackageEnv: (id: string): Promise<Record<string, string>> =>
      ipcRenderer.invoke('loop:package-env-get', id),
    savePackageEnv: (id: string, values: Record<string, string>): Promise<LoopPackage> =>
      ipcRenderer.invoke('loop:save-package-env', id, values),
    clearPackageEnv: (id: string): Promise<LoopPackage> =>
      ipcRenderer.invoke('loop:clear-package-env', id),
    setPackageRemoteId: (id: string, remoteId: number): Promise<LoopPackage> =>
      ipcRenderer.invoke('loop:set-package-remote', id, remoteId),
    setPackagePredefinedTools: (id: string, names?: string[]): Promise<LoopPackage> =>
      ipcRenderer.invoke('loop:set-package-predefined', id, names),
    openToolsDir: (): Promise<void> => ipcRenderer.invoke('loop:open-tools-dir'),
    listExternalSkills: (source: string): Promise<unknown[]> =>
      ipcRenderer.invoke('loop:list-external-skills', source),
    readExternalSkill: (source: string, name: string): Promise<unknown> =>
      ipcRenderer.invoke('loop:read-external-skill', source, name)
  },
  files: {
    pathForFile: (file: File): string => webUtils.getPathForFile(file)
  },
  editor: {
    /** 列举根目录内某层目录；rel 为空表示根。依赖/产物目录已在主进程过滤。 */
    listDir: (root: string, rel: string): Promise<EditorDirEntry[]> =>
      ipcRenderer.invoke('editor:list-dir', root, rel),
    readFile: (root: string, rel: string): Promise<EditorFileRead> =>
      ipcRenderer.invoke('editor:read-file', root, rel),
    writeFile: (root: string, rel: string, content: string): Promise<EditorFileWrite> =>
      ipcRenderer.invoke('editor:write-file', root, rel, content),
    /** 文件类型/体积/mtime，决定走编辑还是预览。 */
    stat: (root: string, rel: string): Promise<EditorStat> =>
      ipcRenderer.invoke('editor:stat', root, rel),
    /** 文件名模糊搜索，主进程按相关度排好序只回前几十条。 */
    searchFiles: (root: string, query: string, limit = 60): Promise<EditorFileSearch> =>
      ipcRenderer.invoke('editor:search-files', root, query, limit),
    /** 全目录内容搜索（rg --json 优先）。 */
    searchContent: (
      root: string,
      query: string,
      options?: EditorSearchOptions
    ): Promise<EditorContentSearch> =>
      ipcRenderer.invoke('editor:search-content', root, query, options),
    /** 跳转定义：唯一命中给 rel/line/col，多命中给候选。 */
    definition: (
      root: string,
      rel: string,
      word: string,
      line?: number
    ): Promise<EditorDefinitionResult> =>
      ipcRenderer.invoke('editor:definition', root, rel, word, line),
    /** 预览协议的目录 token，拼出 ecfile://local/<token>/<rel>。 */
    rootToken: (root: string): Promise<string> => ipcRenderer.invoke('editor:root-token', root),
    /** 用系统默认应用打开（视频编码不支持、超大文件时的兜底）。 */
    openExternal: (root: string, rel: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('editor:open-external', root, rel),
    /** 在系统文件管理器中定位；目录直接打开，文件会打开父目录并选中。 */
    openInFolder: (root: string, rel: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('editor:open-in-folder', root, rel)
  },
  schedule: {
    /** 只读旧版本本机 schedules.json，用于一次性迁移到服务端。 */
    legacyTasks: (): Promise<LegacyScheduleRead> => ipcRenderer.invoke('schedule:legacy-tasks')
  },
  updater: {
    version: (): Promise<string> => ipcRenderer.invoke('updater:version'),
    check: (): Promise<UpdateCheckResult> => ipcRenderer.invoke('updater:check'),
    download: (): Promise<boolean> => ipcRenderer.invoke('updater:download'),
    install: (): Promise<void> => ipcRenderer.invoke('updater:install'),
    onStatus: (cb: (status: UpdateStatus) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, status: UpdateStatus): void => {
        cb(status)
      }
      ipcRenderer.on('updater:status', listener)
      return () => {
        ipcRenderer.removeListener('updater:status', listener)
      }
    }
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}

export type DesktopApi = typeof api
