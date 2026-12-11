import { ElectronAPI } from '@electron-toolkit/preload'
import type {
  AgentPackageIcon,
  AgentPackageInstallResult,
  ConnectorCatalog,
  ConnectorConfig,
  InstalledAgentPackage,
  LocalKind,
  LocalLibrary
} from '../shared/local'
import type { LoopExecutionStatus, WorkspaceEntry, WorkspaceProject } from '../shared/loop'
import type { UpdateCheckResult, UpdateInstallResult, UpdateStatus } from '../shared/updater'
import type { LegacyScheduleRead } from '../shared/schedule'
import type { DetailWindowClosedEvent, DetailWindowOpenRequest } from '../shared/detailWindow'
import type { ProcessTree, ProcessKillRequest } from '../shared/processManager'
import type {
  TerminalAttachRequest,
  TerminalAvailability,
  TerminalCreateRequest,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalCreateResult,
  TerminalSessionInfo
} from '../shared/terminal'
import type { SshProfile, SshSaveRequest, SshTestResult } from '../shared/ssh'
import type {
  BrowserBounds,
  BrowserChangedEvent,
  BrowserCreateRequest,
  BrowserTabInfo,
  BrowserWindowFocusEvent,
  BrowserOpenRequestEvent,
  BrowserPanelOpenEvent,
  BrowserTabCreatedEvent
} from '../shared/browser'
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
import type {
  BlameResult,
  GitBranchListResult,
  GitCommitDetail,
  GitCommitInput,
  GitDiffResult,
  GitImageDiffResult,
  GitInlineChanges,
  GitLogResult,
  GitMutationResult,
  GitRemoteListResult,
  GitRepoInfo,
  GitStashListResult,
  GitIgnoredResult,
  GitStatusResult,
  GitWorktreeListResult
} from '../shared/git'

export interface DesktopApi {
  /** 本机登录态（<数据根>/session.json）与 clientId。 */
  session: {
    read: () => Promise<{ apiBase: string; apiKey: string; legacy: boolean }>
    write: (values: { apiBase?: string; apiKey?: string }) => Promise<{
      apiBase: string
      apiKey: string
    }>
    clear: () => Promise<{ apiBase: string; apiKey: string }>
    clientId: (legacy?: string) => Promise<string>
  }
  loop: {
    /** 启动主进程执行通道；已连接时直接返回当前状态。 */
    executionStart: (clientId?: string) => Promise<LoopExecutionStatus>
    /** 页面全部释放后停止执行通道。 */
    executionStop: () => Promise<void>
    /** 主进程执行通道的状态变化。 */
    onExecutionStatus: (cb: (status: LoopExecutionStatus) => void) => () => void
    getWorkspace: () => Promise<string>
    defaultWorkspace: () => Promise<string>
    forgetWorkspace: (path: string) => Promise<WorkspaceEntry[]>
    listWorkspaceEntries: () => Promise<WorkspaceEntry[]>
    /** 在作品根目录下按会话标题新建项目目录；本机没装 git 时不会建仓库。 */
    createProject: (title: string) => Promise<WorkspaceProject>
    /** 新建项目弹窗：带 gitUrl 时克隆仓库，不带则建空目录并 git init。 */
    cloneProject: (options: {
      name: string
      gitUrl?: string
    }) => Promise<{ ok: boolean; project?: WorkspaceProject; error?: string }>
    setWorkspace: (path: string) => Promise<string>
    setWorkspaceName: (path: string, name: string) => Promise<WorkspaceEntry[]>
    clearWorkspace: () => Promise<void>
    pickDirectory: () => Promise<string>
    isDirectory: (path: string) => Promise<boolean>
    gitRemote: (path: string) => Promise<string>
    /** 本机主机名，连接服务端时作为设备名上报。 */
    hostname: () => Promise<string>
  }
  /** 本机能力目录：工具 / 技能 / MCP 配置，只读写磁盘。 */
  local: {
    library: () => Promise<LocalLibrary>
    /** 连接所有启用的本机 MCP Server，返回工具目录。 */
    syncMcp: (force?: boolean) => Promise<ConnectorCatalog[]>
    readMcp: (slug: string) => Promise<ConnectorConfig | null>
    saveMcp: (slug: string, config: ConnectorConfig) => Promise<ConnectorConfig>
    /** 删除本机文件/目录；服务端条目由渲染层先行删除。 */
    remove: (kind: LocalKind, id: string) => Promise<void>
    openDir: (kind: LocalKind) => Promise<void>
    /** 登记服务端 MCP slug → 本机 slug 的映射，供回调路由。 */
    saveAliases: (pairs: Record<string, string>) => Promise<void>
    /** 选一个 .cpk / .agent 解包安装；取消时返回 null。 */
    installPackage: () => Promise<AgentPackageInstallResult | null>
    /** 按文件路径安装（商店下载后落临时文件、或窗口拖入）。 */
    installPackageFile: (file: string) => Promise<AgentPackageInstallResult>
    /** 按字节安装（商店下载的 base64）；sha256 由商店版本记录提供。 */
    installPackageBytes: (
      base64: string,
      source: string,
      sha256?: string
    ) => Promise<AgentPackageInstallResult>
    listPackages: () => Promise<InstalledAgentPackage[]>
    /** 按包 id 删除它落盘的技能、工具和资产；服务端条目由渲染层先行删除。 */
    uninstallPackage: (id: string) => Promise<InstalledAgentPackage>
    /** 读一个安装包的落盘信息；没装过返回 null。 */
    packageGet: (id: string) => Promise<InstalledAgentPackage | null>
    /** 包自带头像图片（data URL）；没带图标时返回 null。 */
    packageIcon: (id: string) => Promise<AgentPackageIcon | null>
    /** 包配置界面读写自己的配置值。 */
    packageEnv: (id: string) => Promise<Record<string, string>>
    savePackageEnv: (id: string, values: Record<string, string>) => Promise<Record<string, string>>
    clearPackageEnv: (id: string) => Promise<Record<string, string>>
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
  git: {
    repo: (root: string) => Promise<GitRepoInfo>
    init: (root: string) => Promise<GitMutationResult>
    status: (root: string) => Promise<GitStatusResult>
    ignored: (root: string) => Promise<GitIgnoredResult>
    blame: (
      root: string,
      rel: string,
      options?: { ignoreWhitespace?: boolean }
    ) => Promise<BlameResult>
    diff: (
      root: string,
      rel: string,
      options?: { staged?: boolean; context?: number; against?: string }
    ) => Promise<GitDiffResult>
    imageDiff: (
      root: string,
      rel: string,
      options?: { staged?: boolean; against?: string }
    ) => Promise<GitImageDiffResult>
    inlineChanges: (root: string, rel: string) => Promise<GitInlineChanges>
    stage: (root: string, rels: string[]) => Promise<GitMutationResult>
    unstage: (root: string, rels: string[]) => Promise<GitMutationResult>
    discard: (root: string, rels: string[]) => Promise<GitMutationResult>
    commit: (root: string, input: GitCommitInput) => Promise<GitMutationResult>
    log: (
      root: string,
      options?: { limit?: number; skip?: number; rel?: string; ref?: string }
    ) => Promise<GitLogResult>
    commitDetail: (root: string, oid: string) => Promise<GitCommitDetail>
    branches: (root: string) => Promise<GitBranchListResult>
    branch: (root: string, op: unknown) => Promise<GitMutationResult>
    worktrees: (root: string) => Promise<GitWorktreeListResult>
    worktree: (root: string, op: unknown) => Promise<GitMutationResult>
    remotes: (root: string) => Promise<GitRemoteListResult>
    remote: (root: string, op: unknown) => Promise<GitMutationResult>
    stashList: (root: string) => Promise<GitStashListResult>
    stash: (root: string, op: unknown) => Promise<GitMutationResult>
    reset: (
      root: string,
      options: { mode: 'soft' | 'mixed' | 'hard'; target?: string }
    ) => Promise<GitMutationResult>
    revert: (root: string, oid: string) => Promise<GitMutationResult>
    backups: (root: string) => Promise<{
      ok: boolean
      error?: string
      refs: { ref: string; oid: string; time: number }[]
    }>
  }
  schedule: {
    legacyTasks: () => Promise<LegacyScheduleRead>
  }
  processManager: {
    tree: () => Promise<ProcessTree>
    kill: (request: ProcessKillRequest) => Promise<boolean>
  }
  ssh: {
    list: () => Promise<SshProfile[]>
    save: (request: SshSaveRequest) => Promise<SshProfile[]>
    remove: (id: string) => Promise<SshProfile[]>
    test: (request: SshSaveRequest) => Promise<SshTestResult>
  }
  terminal: {
    availability: () => Promise<TerminalAvailability>
    create: (request: TerminalCreateRequest) => Promise<TerminalCreateResult>
    attach: (request: TerminalAttachRequest) => Promise<TerminalCreateResult>
    list: () => Promise<TerminalSessionInfo[]>
    write: (id: string, data: string) => void
    resize: (id: string, cols: number, rows: number) => void
    kill: (id: string) => Promise<void>
    onChanged: (cb: () => void) => () => void
    onData: (cb: (event: TerminalDataEvent) => void) => () => void
    onExit: (cb: (event: TerminalExitEvent) => void) => () => void
    setActive: (id: string | null) => void
    getActive: () => Promise<string | null>
  }
  browser: {
    create: (request?: BrowserCreateRequest) => Promise<BrowserTabInfo>
    close: (id: string) => Promise<void>
    list: () => Promise<BrowserTabInfo[]>
    navigate: (id: string, url: string) => Promise<BrowserTabInfo>
    back: (id: string) => Promise<void>
    forward: (id: string) => Promise<void>
    reload: (id: string) => Promise<void>
    stop: (id: string) => Promise<void>
    setBounds: (id: string, bounds: BrowserBounds) => void
    setActive: (id: string) => void
    onChanged: (cb: (event: BrowserChangedEvent) => void) => () => void
    onClosed: (cb: (event: { tabId: string }) => void) => () => void
    onCloseHotkey: (cb: (event: { tabId: string }) => void) => () => void
    onWindowFocus: (cb: (event: BrowserWindowFocusEvent) => void) => () => void
    onOpenRequest: (cb: (event: BrowserOpenRequestEvent) => void) => () => void
    /** 应用窗口被要求跳到外部网页：主进程拦下后交给面板打开。 */
    onOpenInPanel: (cb: (event: BrowserPanelOpenEvent) => void) => () => void
    /** AI 直接建好的标签：面板把它收进标签栏并激活。 */
    onTabCreated: (cb: (event: BrowserTabCreatedEvent) => void) => () => void
  }
  detailWindow: {
    open: (request: DetailWindowOpenRequest) => Promise<boolean>
    close: () => Promise<void>
    ensureVisible: () => Promise<void>
    openFile: (rel: string) => void
    onClosed: (cb: (event: DetailWindowClosedEvent) => void) => () => void
    onOpenFile: (cb: (rel: string) => void) => () => void
    selectConversation: (id: number) => void
    renameConversation: (id: number) => void
    removeConversation: (id: number) => void
    acknowledgeRun: (id: number) => void
    requestActive: () => void
    setActiveConversation: (id: number | null) => void
    notifyConversationsChanged: () => void
    onSelectConversation: (cb: (id: number) => void) => () => void
    onRenameConversation: (cb: (id: number) => void) => () => void
    onRemoveConversation: (cb: (id: number) => void) => () => void
    onAcknowledgeRun: (cb: (id: number) => void) => () => void
    onActiveConversation: (cb: (id: number | null) => void) => () => void
    onConversationsChanged: (cb: () => void) => () => void
  }
  updater: {
    version: () => Promise<string>
    check: () => Promise<UpdateCheckResult>
    download: () => Promise<boolean>
    install: () => Promise<UpdateInstallResult>
    revealManual: () => Promise<boolean>
    onStatus: (cb: (status: UpdateStatus) => void) => () => void
  }
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: DesktopApi
  }
}
