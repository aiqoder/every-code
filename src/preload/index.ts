import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  ConnectorCatalog,
  ConnectorConfig,
  LocalKind,
  LocalLibrary
} from '../shared/local'
import type { LoopExecutionStatus, WorkspaceEntry } from '../shared/loop'
import type { UpdateCheckResult, UpdateStatus } from '../shared/updater'
import type { LegacyScheduleRead } from '../shared/schedule'
import type { TodoReminderEntry } from '../shared/todo'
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
  type GitCommitContext,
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
      ipcRenderer.invoke('local:save-aliases', pairs)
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
    /** 生成提交说明用的只读上下文：文件清单 + 补丁 + 近期提交风格。 */
    commitContext: (root: string): Promise<GitCommitContext> =>
      ipcRenderer.invoke(GitChannel.commitContext, root),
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
  todo: {
    /** 交给主进程弹系统通知；通知权限被拒时返回 ok=false，渲染层回滚这一轮领取。 */
    notify: (entries: TodoReminderEntry[]): Promise<{ ok: boolean; reason?: string }> =>
      ipcRenderer.invoke('todo:notify', entries),
    /** Dock 角标（macOS），传 0 清空。 */
    setBadge: (count: number): void => ipcRenderer.send('todo:badge', count),
    /** 主进程 60 秒节拍：通知渲染层「该轮询了」。 */
    onPoll: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('todo:poll', listener)
      return () => {
        ipcRenderer.removeListener('todo:poll', listener)
      }
    },
    /** 点系统通知：主进程已经聚焦窗口，这里只带着待办 id 让界面切过去。 */
    onOpen: (cb: (id: string) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, id: unknown): void => {
        cb(typeof id === 'string' ? id : '')
      }
      ipcRenderer.on('todo:open', listener)
      return () => {
        ipcRenderer.removeListener('todo:open', listener)
      }
    }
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
    }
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
