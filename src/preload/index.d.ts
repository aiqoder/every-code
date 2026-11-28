import { ElectronAPI } from '@electron-toolkit/preload'
import type {
  AgentCapabilityState,
  CapabilityConnectorItem,
  CapabilityKind,
  CapabilityLibraryResult,
  CapabilitySelection,
  CapabilitySkillItem,
  CapabilityToolItem,
  ConnectorConfig,
  LocalAgentManifest,
  SaveBindingsResult
} from '../shared/capability'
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
import type { TodoReminderEntry } from '../shared/todo'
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
  GitCommitContext,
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
    /** 本机主机名，连接服务端时作为设备名上报。 */
    hostname: () => Promise<string>
    /** 把本机 MCP 配置交给主进程连接，返回各 Server 的工具目录/错误。 */
    mcpSync: (configs: McpServerConfig[], force?: boolean) => Promise<McpCatalogResult[]>
    listAgentHome: () => Promise<LoopAgentHome>
    installPackage: (filePath?: string, extraReserved?: string[]) => Promise<LoopPackage | null>
    uninstallPackage: (id: string) => Promise<void>
    getPackageEnv: (id: string) => Promise<Record<string, string>>
    savePackageEnv: (id: string, values: Record<string, string>) => Promise<LoopPackage>
    clearPackageEnv: (id: string) => Promise<LoopPackage>
    setPackageRemoteId: (id: string, remoteId: number) => Promise<LoopPackage>
    openToolsDir: () => Promise<void>
    /** 打开本机插件（智能体包）安装目录。 */
    openPackagesDir: () => Promise<void>
    /** 把已安装的包重新打成 .cpk 写到用户选的目录（默认下载目录），返回落盘路径；取消返回空串。 */
    exportPackage: (id: string) => Promise<string>
    /** 列出本机 Claude Code / OpenCode 的技能候选（source: 'claude' | 'opencode'）。 */
    listExternalSkills: (source: 'claude' | 'opencode') => Promise<unknown[]>
    /** 读取选中的外部技能目录文件，内容为 base64。 */
    readExternalSkill: (
      source: 'claude' | 'opencode',
      name: string
    ) => Promise<{ name: string; path: string; files: { relPath: string; base64: string }[] }>
  }
  /** 能力中心：总目录 / 智能体绑定 / 商店安装，全部只落在本机磁盘。 */
  capability: {
    /** 总目录 + 各条目被哪些智能体使用；force 为 true 时重连全部连接器。 */
    library: (force?: boolean) => Promise<CapabilityLibraryResult>
    state: (agentId: string) => Promise<AgentCapabilityState>
    save: (
      agentId: string,
      selection: CapabilitySelection,
      version?: string
    ) => Promise<SaveBindingsResult>
    /** 发起对话前取这个智能体的运行时清单。 */
    resolve: (agentId: string) => Promise<LocalAgentManifest>
    importTool: (filePath?: string, id?: string) => Promise<CapabilityToolItem | null>
    importSkillZip: (filePath?: string) => Promise<CapabilitySkillItem | null>
    importSkillDir: (path?: string) => Promise<CapabilitySkillItem | null>
    listExternalSkills: (source: 'claude' | 'opencode') => Promise<unknown[]>
    importExternalSkill: (
      source: 'claude' | 'opencode',
      name: string
    ) => Promise<CapabilitySkillItem | null>
    /** 传 JSON 文件路径，或直接传配置对象（slug 必填）。 */
    importConnector: (
      input?: string | Record<string, unknown>,
      slug?: string
    ) => Promise<CapabilityConnectorItem | null>
    readConnector: (slug: string) => Promise<ConnectorConfig>
    saveConnector: (slug: string, config: ConnectorConfig) => Promise<ConnectorConfig>
    remove: (kind: CapabilityKind, id: string) => Promise<void>
    openAgentDir: (agentId: string) => Promise<void>
    openCapabilityDir: (kind: CapabilityKind) => Promise<void>
    /** 安装商店下载好的包（base64），主进程按 sha256 校验后再装。 */
    installStore: (base64: string, sha256: string) => Promise<LoopPackage>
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
    commitContext: (root: string) => Promise<GitCommitContext>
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
  todo: {
    notify: (entries: TodoReminderEntry[]) => Promise<{ ok: boolean; reason?: string }>
    setBadge: (count: number) => void
    onPoll: (cb: () => void) => () => void
    onOpen: (cb: (id: string) => void) => () => void
  }
  processManager: {
    tree: () => Promise<ProcessTree>
    kill: (request: ProcessKillRequest) => Promise<boolean>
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
