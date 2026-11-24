/**
 * Git 功能的共享类型与 IPC 通道常量。
 *
 * 主进程独占执行本机 git CLI，渲染层只发结构化白名单请求；rel 一律相对根目录、
 * / 分隔。所有返回结构统一带 `ok` 与可选 `error`，失败时 `error` 是 git 原始 stderr。
 */

/** 仓库探测结果。`ok=false` 表示命令执行出错；`isRepo=false` 表示目录不在仓库内。 */
export interface GitRepoInfo {
  ok: boolean
  error?: string
  isRepo: boolean
  /** .git 目录绝对路径。 */
  gitDir?: string
  /** HEAD 短哈希；无任何提交时为空。 */
  head?: string
  /** 当前分支名；detached HEAD 时为空。 */
  branch?: string
  detached?: boolean
  /** 上游引用，如 origin/main；无上游时为空。 */
  upstream?: string
  bare?: boolean
  /** 本机 git 版本号字符串，如 2.42.0。 */
  version?: string
  /** 领先 / 落后上游的提交数。 */
  ahead: number
  behind: number
}

/** 变更状态码：对齐 porcelain 的 XY 首字母语义。 */
export type GitStatusCode = 'M' | 'A' | 'D' | 'R' | 'U' | '?'

export interface GitFileStatus {
  rel: string
  kind: GitStatusCode
  /** 是否已暂存（index 侧有改动）。 */
  staged: boolean
  /** 工作区侧是否有未暂存改动。 */
  unstaged: boolean
  added: number
  deleted: number
  /** 是否处于冲突未解决态。 */
  conflict?: boolean
  /** 重命名/复制后的新路径（kind=R 时）。 */
  newRel?: string
}

/** 被 .gitignore / exclude 命中的路径（目录以 / 结尾），仅用于编辑器灰显。 */
export interface GitIgnoredResult {
  ok: boolean
  error?: string
  paths: string[]
}

export interface GitStatusResult {
  ok: boolean
  error?: string
  staged: GitFileStatus[]
  unstaged: GitFileStatus[]
  conflicted: GitFileStatus[]
  ahead: number
  behind: number
}

/** 单条 blame 记录，行号从 1 开始，与编辑器一致。 */
export interface BlameLine {
  line: number
  /** 完整哈希；未提交行为 null。 */
  oid: string | null
  author: string
  authorMail: string
  /** 毫秒时间戳。 */
  authorTime: number
  /** 提交标题首行。 */
  summary: string
}

export interface BlameResult {
  ok: boolean
  error?: string
  /** 文件是否被 git 跟踪；未跟踪/二进制/非仓库时为 false，lines 为空。 */
  tracked: boolean
  lines: BlameLine[]
}

/** 提交记录（历史列表项）。 */
export interface GitCommit {
  oid: string
  author: string
  authorMail: string
  authorTime: number
  summary: string
  /** 是否为合并提交（parents > 1）。 */
  merge: boolean
}

export interface GitLogResult {
  ok: boolean
  error?: string
  commits: GitCommit[]
  hasMore: boolean
}

/** 补丁里的一行。oldNo/newNo 是各自侧的行号，删除行没有新行号。 */
export interface GitDiffLine {
  type: 'add' | 'del' | 'context'
  text: string
  oldNo: number | null
  newNo: number | null
}

/** 一个 hunk：@@ 头 + 行。可直接用于「整块暂存」拼补丁。 */
export interface GitDiffHunk {
  /** 原始 @@ 头，如 `@@ -12,7 +12,9 @@`。 */
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: GitDiffLine[]
}

export interface GitDiffResult {
  ok: boolean
  error?: string
  rel: string
  /** 是否读取的是 index（暂存）侧。 */
  staged: boolean
  binary: boolean
  hunks: GitDiffHunk[]
  added: number
  deleted: number
  /** 输出被截断（超过上限）。 */
  truncated?: boolean
}

/** 图片差异的一侧：`dataUrl` 为空表示该版本不存在（新增/删除）。 */
export interface GitImageSide {
  dataUrl: string | null
  /** 原始字节数；该侧不存在时为 0。 */
  size: number
  /** 超过体积上限，未加载字节。 */
  tooLarge?: boolean
}

/** 二进制图片文件的版本对比：给渲染层直接可用的两侧数据。 */
export interface GitImageDiffResult {
  ok: boolean
  error?: string
  rel: string
  before: GitImageSide
  after: GitImageSide
  /** 两侧的版本标签，如 `HEAD` / `暂存区` / `工作区`。 */
  beforeLabel: string
  afterLabel: string
}

/** 提交里改动的单个文件。 */
export interface GitFileChange {
  rel: string
  /** A/M/D/R/C 之一。 */
  status: string
  additions: number
  deletions: number
  binary: boolean
}

/** 提交详情：卡片与历史面板共用。 */
export interface GitCommitDetail {
  ok: boolean
  error?: string
  oid?: string
  author?: string
  authorMail?: string
  authorTime?: number
  committer?: string
  committerTime?: number
  summary?: string
  body?: string
  parents?: string[]
  files?: GitFileChange[]
  additions?: number
  deletions?: number
}

export interface GitBranch {
  name: string
  current: boolean
  remote: boolean
  upstream?: string
  oid?: string
  subject?: string
  ahead: number
  behind: number
}

export interface GitBranchListResult {
  ok: boolean
  error?: string
  branches: GitBranch[]
  /** 当前 HEAD 短哈希；无提交时为空。 */
  head?: string
  detached: boolean
  /** 已配置的远端名。 */
  remotes: string[]
}

export interface GitRemote {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface GitRemoteListResult {
  ok: boolean
  error?: string
  remotes: GitRemote[]
}

/**
 * 一个工作区（git worktree）。主工作区就是仓库根目录，其余由
 * `git worktree add` 挂在别处，各自占一条分支。
 */
export interface GitWorktree {
  /** 工作区绝对路径。 */
  path: string
  /** 目录名，展示用。 */
  name: string
  /** HEAD 短哈希。 */
  head?: string
  /** 占用的分支短名；detached 时为空。 */
  branch?: string
  detached: boolean
  bare: boolean
  /** 被 git 锁定时的原因。 */
  locked?: string
  /** 目录已不在磁盘上，只剩一条登记（可用 prune 清掉）。 */
  prunable?: boolean
  main: boolean
  /** 目录当前是否存在。 */
  exists: boolean
}

export interface GitWorktreeListResult {
  ok: boolean
  error?: string
  worktrees: GitWorktree[]
  /** 仓库根目录，用于和原始路径比对。 */
  root?: string
}

/**
 * 生成提交说明用的上下文：一次改动涉及的文件、补丁与仓库近期风格。
 * 暂存区非空时取暂存区，否则取工作区（含未跟踪文件）。
 */
export interface GitCommitFileSummary {
  rel: string
  status: string
  additions: number
  deletions: number
  binary: boolean
}

export interface GitCommitContext {
  ok: boolean
  error?: string
  /** true 表示 patch 来自暂存区。 */
  staged: boolean
  branch?: string
  files: GitCommitFileSummary[]
  /** 拼好的统一 diff 文本，超长会被截断。 */
  patch: string
  /** 最近提交的首行，供模型模仿仓库风格。 */
  recent: string[]
  truncated?: boolean
}

/** 写操作统一返回：失败时带 git 原始 stderr 和本次命令，便于用户自查。 */
export interface GitMutationResult {
  ok: boolean
  error?: string
  /** 组合后的命令，形如 `git commit -m ...`，仅用于展示。 */
  command?: string
  /** stdout + stderr，hooks 的输出原样回显。 */
  output?: string
  /** 产生的新提交哈希（commit/amend 时）。 */
  oid?: string
}

export interface GitCommitInput {
  message: string
  amend?: boolean
  signoff?: boolean
  allowEmpty?: boolean
}

/** 储藏项。 */
export interface GitStashEntry {
  index: number
  ref: string
  message: string
  time: number
  branch?: string
}

export interface GitStashListResult {
  ok: boolean
  error?: string
  entries: GitStashEntry[]
}

/** 行内变更指示：相对 HEAD 的增删行号。 */
export interface GitInlineChanges {
  ok: boolean
  error?: string
  added: number[]
  modified: number[]
}

/** 破坏性动作前留下的备份引用（refs/backup/*）。 */
export interface GitBackupRef {
  ref: string
  oid: string
  time: number
}

export interface GitBackupList {
  ok: boolean
  error?: string
  refs: GitBackupRef[]
}

/** IPC 通道名集中定义，main 注册与 preload 暴露共用，避免两边字符串漂移。 */
export const GitChannel = {
  repo: 'git:repo',
  init: 'git:init',
  status: 'git:status',
  ignored: 'git:ignored',
  stage: 'git:stage',
  unstage: 'git:unstage',
  discard: 'git:discard',
  diff: 'git:diff',
  imageDiff: 'git:image-diff',
  commitContext: 'git:commit-context',
  commit: 'git:commit',
  log: 'git:log',
  commitDetail: 'git:commit-detail',
  branch: 'git:branch',
  worktree: 'git:worktree',
  remote: 'git:remote',
  blame: 'git:blame',
  inlineChanges: 'git:inline-changes',
  stash: 'git:stash',
  reset: 'git:reset',
  revert: 'git:revert',
  backups: 'git:backups'
} as const
