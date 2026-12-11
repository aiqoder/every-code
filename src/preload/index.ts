import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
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
import {
  DetailWindowChannel,
  type DetailWindowClosedEvent,
  type DetailWindowOpenRequest
} from '../shared/detailWindow'
import {
  ProcessManagerChannel,
  type ProcessTree,
  type ProcessKillRequest
} from '../shared/processManager'
import {
  TerminalChannel,
  type TerminalAttachRequest,
  type TerminalAvailability,
  type TerminalCreateRequest,
  type TerminalDataEvent,
  type TerminalExitEvent,
  type TerminalCreateResult,
  type TerminalSessionInfo
} from '../shared/terminal'
import { SshChannel, type SshProfile, type SshSaveRequest, type SshTestResult } from '../shared/ssh'
import {
  BrowserChannel,
  type BrowserBounds,
  type BrowserChangedEvent,
  type BrowserCreateRequest,
  type BrowserTabInfo,
  type BrowserWindowFocusEvent,
  type BrowserOpenRequestEvent,
  type BrowserPanelOpenEvent,
  type BrowserTabCreatedEvent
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
import {
  GitChannel,
  type BlameResult,
  type GitBranchListResult,
  type GitCommitDetail,
  type GitCommitInput,
  type GitIgnoredResult,
  type GitDiffResult,
  type GitImageDiffResult,
  type GitInlineChanges,
  type GitLogResult,
  type GitMutationResult,
  type GitRemoteListResult,
  type GitRepoInfo,
  type GitStashListResult,
  type GitStatusResult,
  type GitWorktreeListResult
} from '../shared/git'

const api = {
  /** 本机登录态（<数据根>/session.json）。密钥只在主进程与渲染层内存里流转。 */
  session: {
    read: (): Promise<{ apiBase: string; apiKey: string; legacy: boolean }> =>
      ipcRenderer.invoke('session:read'),
    write: (values: {
      apiBase?: string
      apiKey?: string
    }): Promise<{ apiBase: string; apiKey: string }> => ipcRenderer.invoke('session:write', values),
    clear: (): Promise<{ apiBase: string; apiKey: string }> => ipcRenderer.invoke('session:clear'),
    /** 本机 clientId，落在 <数据根>/client-id；legacy 是升级前的 localStorage 值。 */
    clientId: (legacy?: string): Promise<string> => ipcRenderer.invoke('session:client-id', legacy)
  },
  loop: {
    /** 启动主进程执行通道；已连接时直接返回当前状态。 */
    executionStart: (clientId?: string): Promise<LoopExecutionStatus> =>
      ipcRenderer.invoke('loop:execution-start', clientId),
    /** 页面全部释放后停止执行通道。 */
    executionStop: (): Promise<void> => ipcRenderer.invoke('loop:execution-stop'),
    /** 主进程执行通道的状态变化（connecting / open / closed / idle）。 */
    onExecutionStatus: (cb: (status: LoopExecutionStatus) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, status: LoopExecutionStatus): void => cb(status)
      ipcRenderer.on('loop:execution-status', listener)
      return () => {
        ipcRenderer.removeListener('loop:execution-status', listener)
      }
    },
    getWorkspace: (): Promise<string> => ipcRenderer.invoke('loop:get-workspace'),
    defaultWorkspace: (): Promise<string> => ipcRenderer.invoke('loop:default-workspace'),
    forgetWorkspace: (path: string): Promise<WorkspaceEntry[]> =>
      ipcRenderer.invoke('loop:forget-workspace', path),
    listWorkspaceEntries: (): Promise<WorkspaceEntry[]> =>
      ipcRenderer.invoke('loop:list-workspace-entries'),
    /** 在作品根目录下按会话标题新建项目目录；本机没装 git 时不会建仓库。 */
    createProject: (title: string): Promise<WorkspaceProject> =>
      ipcRenderer.invoke('loop:create-project', title),
    /**
     * 新建项目弹窗：按项目名在作品根下建目录；带 gitUrl 时把仓库克隆进去，
     * 不带地址则建空目录并 git init。失败时 error 为 git 原文。
     */
    cloneProject: (options: {
      name: string
      gitUrl?: string
    }): Promise<{ ok: boolean; project?: WorkspaceProject; error?: string }> =>
      ipcRenderer.invoke('loop:clone-project', options),
    setWorkspace: (path: string): Promise<string> => ipcRenderer.invoke('loop:set-workspace', path),
    setWorkspaceName: (path: string, name: string): Promise<WorkspaceEntry[]> =>
      ipcRenderer.invoke('loop:set-workspace-name', path, name),
    clearWorkspace: (): Promise<void> => ipcRenderer.invoke('loop:clear-workspace'),
    pickDirectory: (): Promise<string> => ipcRenderer.invoke('loop:pick-directory'),
    isDirectory: (path: string): Promise<boolean> => ipcRenderer.invoke('loop:is-directory', path),
    /** 目录的 Git 远端地址；没装 git 或不是仓库时返回空串。 */
    gitRemote: (path: string): Promise<string> => ipcRenderer.invoke('loop:git-remote', path),
    hostname: (): Promise<string> => ipcRenderer.invoke('loop:hostname')
  },
  /** 本机能力目录：工具 / 技能 / MCP 配置，只读写磁盘。 */
  local: {
    library: (): Promise<LocalLibrary> => ipcRenderer.invoke('local:library'),
    /** 连接所有启用的本机 MCP Server，返回工具目录。 */
    syncMcp: (force?: boolean): Promise<ConnectorCatalog[]> =>
      ipcRenderer.invoke('local:sync-mcp', force === true),
    readMcp: (slug: string): Promise<ConnectorConfig | null> =>
      ipcRenderer.invoke('local:read-mcp', slug),
    saveMcp: (slug: string, config: ConnectorConfig): Promise<ConnectorConfig> =>
      ipcRenderer.invoke('local:save-mcp', slug, config),
    /** 删除本机文件/目录；服务端条目由渲染层先行删除。 */
    remove: (kind: LocalKind, id: string): Promise<void> =>
      ipcRenderer.invoke('local:remove', kind, id),
    openDir: (kind: LocalKind): Promise<void> => ipcRenderer.invoke('local:open-dir', kind),
    /** 登记服务端 MCP slug → 本机 slug 的映射，供回调路由。 */
    saveAliases: (pairs: Record<string, string>): Promise<void> =>
      ipcRenderer.invoke('local:save-aliases', pairs),
    /** 选一个 .cpk / .agent 解包安装；取消时返回 null。 */
    installPackage: (): Promise<AgentPackageInstallResult | null> =>
      ipcRenderer.invoke('local:install-package'),
    /** 按文件路径安装（商店下载后落临时文件、或窗口拖入）。 */
    installPackageFile: (file: string): Promise<AgentPackageInstallResult> =>
      ipcRenderer.invoke('local:install-package-file', file),
    /** 按字节安装（商店下载的 base64）；sha256 由商店版本记录提供。 */
    installPackageBytes: (
      base64: string,
      source: string,
      sha256?: string
    ): Promise<AgentPackageInstallResult> =>
      ipcRenderer.invoke('local:install-package-bytes', base64, source, sha256),
    listPackages: (): Promise<InstalledAgentPackage[]> => ipcRenderer.invoke('local:list-packages'),
    /** 按包 id 删除它落盘的技能、工具和资产；服务端条目由渲染层先行删除。 */
    uninstallPackage: (id: string): Promise<InstalledAgentPackage> =>
      ipcRenderer.invoke('local:uninstall-package', id),
    /** 读一个安装包的落盘信息；没装过返回 null。 */
    packageGet: (id: string): Promise<InstalledAgentPackage | null> =>
      ipcRenderer.invoke('local:package-get', id),
    /** 包自带头像图片（data URL）；没带图标时返回 null。 */
    packageIcon: (id: string): Promise<AgentPackageIcon | null> =>
      ipcRenderer.invoke('local:package-icon', id),
    /** 包配置界面读写自己的配置值。 */
    packageEnv: (id: string): Promise<Record<string, string>> =>
      ipcRenderer.invoke('local:package-env', id),
    savePackageEnv: (id: string, values: Record<string, string>): Promise<Record<string, string>> =>
      ipcRenderer.invoke('local:package-env-set', id, values),
    clearPackageEnv: (id: string): Promise<Record<string, string>> =>
      ipcRenderer.invoke('local:package-env-clear', id)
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
  git: {
    repo: (root: string): Promise<GitRepoInfo> => ipcRenderer.invoke(GitChannel.repo, root),
    /** 在当前目录初始化 Git 仓库。 */
    init: (root: string): Promise<GitMutationResult> => ipcRenderer.invoke(GitChannel.init, root),
    status: (root: string): Promise<GitStatusResult> => ipcRenderer.invoke(GitChannel.status, root),
    ignored: (root: string): Promise<GitIgnoredResult> =>
      ipcRenderer.invoke(GitChannel.ignored, root),
    blame: (
      root: string,
      rel: string,
      options?: { ignoreWhitespace?: boolean }
    ): Promise<BlameResult> => ipcRenderer.invoke(GitChannel.blame, root, rel, options),
    diff: (
      root: string,
      rel: string,
      options?: { staged?: boolean; context?: number; against?: string }
    ): Promise<GitDiffResult> => ipcRenderer.invoke(GitChannel.diff, root, rel, options),
    imageDiff: (
      root: string,
      rel: string,
      options?: { staged?: boolean; against?: string }
    ): Promise<GitImageDiffResult> => ipcRenderer.invoke(GitChannel.imageDiff, root, rel, options),
    inlineChanges: (root: string, rel: string): Promise<GitInlineChanges> =>
      ipcRenderer.invoke(GitChannel.inlineChanges, root, rel),
    stage: (root: string, rels: string[]): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.stage, root, rels),
    unstage: (root: string, rels: string[]): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.unstage, root, rels),
    discard: (root: string, rels: string[]): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.discard, root, rels),
    commit: (root: string, input: GitCommitInput): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.commit, root, input),
    log: (
      root: string,
      options?: { limit?: number; skip?: number; rel?: string; ref?: string }
    ): Promise<GitLogResult> => ipcRenderer.invoke(GitChannel.log, root, options),
    commitDetail: (root: string, oid: string): Promise<GitCommitDetail> =>
      ipcRenderer.invoke(GitChannel.commitDetail, root, oid),
    branches: (root: string): Promise<GitBranchListResult> =>
      ipcRenderer.invoke(GitChannel.branch, root),
    branch: (root: string, op: unknown): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.branch, root, op),
    worktrees: (root: string): Promise<GitWorktreeListResult> =>
      ipcRenderer.invoke(GitChannel.worktree, root),
    worktree: (root: string, op: unknown): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.worktree, root, op),
    remotes: (root: string): Promise<GitRemoteListResult> =>
      ipcRenderer.invoke(GitChannel.remote, root),
    remote: (root: string, op: unknown): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.remote, root, op),
    stashList: (root: string): Promise<GitStashListResult> =>
      ipcRenderer.invoke(GitChannel.stash, root),
    stash: (root: string, op: unknown): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.stash, root, op),
    reset: (
      root: string,
      options: { mode: 'soft' | 'mixed' | 'hard'; target?: string }
    ): Promise<GitMutationResult> => ipcRenderer.invoke(GitChannel.reset, root, options),
    revert: (root: string, oid: string): Promise<GitMutationResult> =>
      ipcRenderer.invoke(GitChannel.revert, root, oid),
    backups: (
      root: string
    ): Promise<{
      ok: boolean
      error?: string
      refs: { ref: string; oid: string; time: number }[]
    }> => ipcRenderer.invoke(GitChannel.backups, root)
  },
  schedule: {
    /** 只读旧版本本机 schedules.json，用于一次性迁移到服务端。 */
    legacyTasks: (): Promise<LegacyScheduleRead> => ipcRenderer.invoke('schedule:legacy-tasks')
  },
  processManager: {
    /** 主应用为根、按 ppid 展开的进程树（含 Electron 自己的 helper）。 */
    tree: (): Promise<ProcessTree> => ipcRenderer.invoke(ProcessManagerChannel.tree),
    /** 结束一个进程：有会话按会话杀，有 pgid 整组杀，只有 pid 就单杀。 */
    kill: (request: ProcessKillRequest): Promise<boolean> =>
      ipcRenderer.invoke(ProcessManagerChannel.kill, request)
  },
  terminal: {
    /** 本机能不能开终端（node-pty 是否加载成功、默认 shell 是谁）。 */
    availability: (): Promise<TerminalAvailability> =>
      ipcRenderer.invoke(TerminalChannel.availability),
    create: (request: TerminalCreateRequest): Promise<TerminalCreateResult> =>
      ipcRenderer.invoke(TerminalChannel.create, request),
    /** 接上已有会话（切页签 / 重开面板），返回会话信息与历史输出。 */
    attach: (request: TerminalAttachRequest): Promise<TerminalCreateResult> =>
      ipcRenderer.invoke(TerminalChannel.attach, request),
    /** 本窗口还活着的会话，用来恢复页签。 */
    list: (): Promise<TerminalSessionInfo[]> => ipcRenderer.invoke(TerminalChannel.list),
    /** 键盘输入走 send：每次按键都要过一趟 IPC，不能再等一个 promise。 */
    write: (id: string, data: string): void => ipcRenderer.send(TerminalChannel.write, id, data),
    resize: (id: string, cols: number, rows: number): void =>
      ipcRenderer.send(TerminalChannel.resize, id, cols, rows),
    kill: (id: string): Promise<void> => ipcRenderer.invoke(TerminalChannel.kill, id),
    onChanged: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on(TerminalChannel.changed, listener)
      return () => {
        ipcRenderer.removeListener(TerminalChannel.changed, listener)
      }
    },
    onData: (cb: (event: TerminalDataEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: TerminalDataEvent): void => cb(payload)
      ipcRenderer.on(TerminalChannel.data, listener)
      return () => {
        ipcRenderer.removeListener(TerminalChannel.data, listener)
      }
    },
    onExit: (cb: (event: TerminalExitEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: TerminalExitEvent): void => cb(payload)
      ipcRenderer.on(TerminalChannel.exit, listener)
      return () => {
        ipcRenderer.removeListener(TerminalChannel.exit, listener)
      }
    },
    /** 上报当前激活的终端页签：shell_exec({ session_id: 'active' }) 默认操作它。 */
    setActive: (id: string | null): void => ipcRenderer.send(TerminalChannel.active, id),
    /** 读回当前激活的终端会话 id */
    getActive: (): Promise<string | null> => ipcRenderer.invoke(TerminalChannel.getActive)
  },
  ssh: {
    list: (): Promise<SshProfile[]> => ipcRenderer.invoke(SshChannel.list),
    save: (request: SshSaveRequest): Promise<SshProfile[]> =>
      ipcRenderer.invoke(SshChannel.save, request),
    remove: (id: string): Promise<SshProfile[]> => ipcRenderer.invoke(SshChannel.delete, id),
    test: (request: SshSaveRequest): Promise<SshTestResult> =>
      ipcRenderer.invoke(SshChannel.test, request)
  },
  browser: {
    /** 新建浏览器标签，返回标签信息（初始地址非法时打开默认首页）。 */
    create: (request: BrowserCreateRequest = {}): Promise<BrowserTabInfo> =>
      ipcRenderer.invoke(BrowserChannel.create, request),
    /** 关闭标签并销毁对应 webContents。 */
    close: (id: string): Promise<void> => ipcRenderer.invoke(BrowserChannel.close, id),
    /** 本窗口还活着的浏览器标签，用来恢复标签条。 */
    list: (): Promise<BrowserTabInfo[]> => ipcRenderer.invoke(BrowserChannel.list),
    navigate: (id: string, url: string): Promise<BrowserTabInfo> =>
      ipcRenderer.invoke(BrowserChannel.navigate, id, url),
    back: (id: string): Promise<void> => ipcRenderer.invoke(BrowserChannel.back, id),
    forward: (id: string): Promise<void> => ipcRenderer.invoke(BrowserChannel.forward, id),
    reload: (id: string): Promise<void> => ipcRenderer.invoke(BrowserChannel.reload, id),
    stop: (id: string): Promise<void> => ipcRenderer.invoke(BrowserChannel.stop, id),
    /** 高频：把占位 div 的矩形报给主进程，走 send。 */
    setBounds: (id: string, bounds: BrowserBounds): void =>
      ipcRenderer.send(BrowserChannel.setBounds, id, bounds),
    /** 报告当前激活标签：AI / agent-browser 据此定位「当前页」。 */
    setActive: (id: string): void => ipcRenderer.send(BrowserChannel.setActive, id),
    onChanged: (cb: (event: BrowserChangedEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: BrowserChangedEvent): void => cb(payload)
      ipcRenderer.on(BrowserChannel.changed, listener)
      return () => {
        ipcRenderer.removeListener(BrowserChannel.changed, listener)
      }
    },
    onClosed: (cb: (event: { tabId: string }) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: { tabId: string }): void => cb(payload)
      ipcRenderer.on(BrowserChannel.closed, listener)
      return () => {
        ipcRenderer.removeListener(BrowserChannel.closed, listener)
      }
    },
    /** 页面聚焦时按 ⌘W：主进程拦下来转到这里。 */
    onCloseHotkey: (cb: (event: { tabId: string }) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: { tabId: string }): void => cb(payload)
      ipcRenderer.on(BrowserChannel.closeHotkey, listener)
      return () => {
        ipcRenderer.removeListener(BrowserChannel.closeHotkey, listener)
      }
    },
    /** 宿主窗口的系统焦点变化：切到别的应用要藏 view，点进页面不能藏。 */
    onWindowFocus: (cb: (event: BrowserWindowFocusEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: BrowserWindowFocusEvent): void =>
        cb(payload)
      ipcRenderer.on(BrowserChannel.windowFocus, listener)
      return () => {
        ipcRenderer.removeListener(BrowserChannel.windowFocus, listener)
      }
    },
    /** 页面里点了会开新窗口的链接：渲染层在面板里开新标签，不再丢给系统浏览器。 */
    onOpenRequest: (cb: (event: BrowserOpenRequestEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: BrowserOpenRequestEvent): void =>
        cb(payload)
      ipcRenderer.on(BrowserChannel.openRequest, listener)
      return () => {
        ipcRenderer.removeListener(BrowserChannel.openRequest, listener)
      }
    },
    /**
     * 应用窗口被要求跳到外部网页（AI / CDP 导航）：主进程已经拦下，
     * 这里在详情面板里开标签——停靠态和独立窗口都走这一条。
     */
    onOpenInPanel: (cb: (event: BrowserPanelOpenEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: BrowserPanelOpenEvent): void =>
        cb(payload)
      ipcRenderer.on(BrowserChannel.openInPanel, listener)
      return () => {
        ipcRenderer.removeListener(BrowserChannel.openInPanel, listener)
      }
    },
    /** AI 直接建好的标签：渲染层把它收进面板标签栏并激活。 */
    onTabCreated: (cb: (event: BrowserTabCreatedEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: BrowserTabCreatedEvent): void =>
        cb(payload)
      ipcRenderer.on(BrowserChannel.tabCreated, listener)
      return () => {
        ipcRenderer.removeListener(BrowserChannel.tabCreated, listener)
      }
    }
  },
  detailWindow: {
    /** 把详情面板提到独立窗口；返回 false 表示主窗口不在。 */
    open: (request: DetailWindowOpenRequest): Promise<boolean> =>
      ipcRenderer.invoke(DetailWindowChannel.open, request),
    /** 弹窗里关闭自己（关闭按钮 / 收回停靠）。 */
    close: (): Promise<void> => ipcRenderer.invoke(DetailWindowChannel.close),
    /** 面板展开时把主窗口收回工作区。 */
    ensureVisible: (): Promise<void> => ipcRenderer.invoke(DetailWindowChannel.ensureVisible),
    /** 弹窗里的文件树点了文件，转给主窗口编辑器。 */
    openFile: (rel: string): void => ipcRenderer.send(DetailWindowChannel.openFile, rel),
    /** 弹窗里的会话列表动作，统一转回主窗口处理，避免两套业务逻辑。 */
    selectConversation: (id: number): void =>
      ipcRenderer.send(DetailWindowChannel.selectConversation, id),
    renameConversation: (id: number): void =>
      ipcRenderer.send(DetailWindowChannel.renameConversation, id),
    removeConversation: (id: number): void =>
      ipcRenderer.send(DetailWindowChannel.removeConversation, id),
    acknowledgeRun: (id: number): void => ipcRenderer.send(DetailWindowChannel.acknowledgeRun, id),
    /** 弹窗启动时同步主窗口当前会话；主窗口切会话时也走这条通道推过去。 */
    requestActive: (): void => ipcRenderer.send(DetailWindowChannel.requestActive),
    setActiveConversation: (id: number | null): void =>
      ipcRenderer.send(DetailWindowChannel.setActiveConversation, id),
    notifyConversationsChanged: (): void =>
      ipcRenderer.send(DetailWindowChannel.conversationsChanged),
    onSelectConversation: (cb: (id: number) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, id: number): void => cb(id)
      ipcRenderer.on(DetailWindowChannel.selectConversation, listener)
      return () => ipcRenderer.removeListener(DetailWindowChannel.selectConversation, listener)
    },
    onRenameConversation: (cb: (id: number) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, id: number): void => cb(id)
      ipcRenderer.on(DetailWindowChannel.renameConversation, listener)
      return () => ipcRenderer.removeListener(DetailWindowChannel.renameConversation, listener)
    },
    onRemoveConversation: (cb: (id: number) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, id: number): void => cb(id)
      ipcRenderer.on(DetailWindowChannel.removeConversation, listener)
      return () => ipcRenderer.removeListener(DetailWindowChannel.removeConversation, listener)
    },
    onAcknowledgeRun: (cb: (id: number) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, id: number): void => cb(id)
      ipcRenderer.on(DetailWindowChannel.acknowledgeRun, listener)
      return () => ipcRenderer.removeListener(DetailWindowChannel.acknowledgeRun, listener)
    },
    onActiveConversation: (cb: (id: number | null) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, id: number | null): void => cb(id)
      ipcRenderer.on(DetailWindowChannel.activeConversation, listener)
      return () => ipcRenderer.removeListener(DetailWindowChannel.activeConversation, listener)
    },
    onConversationsChanged: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on(DetailWindowChannel.conversationsChanged, listener)
      return () => ipcRenderer.removeListener(DetailWindowChannel.conversationsChanged, listener)
    },
    /** 主窗口监听：独立窗口已关闭。 */
    onClosed: (cb: (event: DetailWindowClosedEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: DetailWindowClosedEvent): void =>
        cb(payload)
      ipcRenderer.on(DetailWindowChannel.closed, listener)
      return () => {
        ipcRenderer.removeListener(DetailWindowChannel.closed, listener)
      }
    },
    /** 主窗口监听：弹窗请求打开某个文件。 */
    onOpenFile: (cb: (rel: string) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, rel: string): void => cb(rel)
      ipcRenderer.on(DetailWindowChannel.openFile, listener)
      return () => {
        ipcRenderer.removeListener(DetailWindowChannel.openFile, listener)
      }
    }
  },
  updater: {
    version: (): Promise<string> => ipcRenderer.invoke('updater:version'),
    check: (): Promise<UpdateCheckResult> => ipcRenderer.invoke('updater:check'),
    download: (): Promise<boolean> => ipcRenderer.invoke('updater:download'),
    install: (): Promise<UpdateInstallResult> => ipcRenderer.invoke('updater:install'),
    revealManual: (): Promise<boolean> => ipcRenderer.invoke('updater:reveal-manual'),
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
