import type {
  BlameResult,
  GitBackupList,
  GitBranchListResult,
  GitCommitContext,
  GitCommitDetail,
  GitCommitInput,
  GitDiffResult,
  GitIgnoredResult,
  GitImageDiffResult,
  GitInlineChanges,
  GitLogResult,
  GitMutationResult,
  GitRemoteListResult,
  GitRepoInfo,
  GitStashListResult,
  GitStatusResult,
  GitWorktreeListResult
} from '@shared/git'

/**
 * Git 功能的渲染层唯一入口。组件只认这一层，看不到 IPC；
 * 桌面端不可用或调用失败时返回结构化兜底，不向上抛异常。
 */

type GitApi = Window['api']['git']

function gitApi(): GitApi | null {
  return window.api?.git || null
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

const repoFallback: GitRepoInfo = {
  ok: false,
  error: '桌面端不可用',
  isRepo: false,
  ahead: 0,
  behind: 0
}
const statusFallback: GitStatusResult = {
  ok: false,
  error: '桌面端不可用',
  staged: [],
  unstaged: [],
  conflicted: [],
  ahead: 0,
  behind: 0
}
const blameFallback: BlameResult = { ok: false, error: '桌面端不可用', tracked: false, lines: [] }
const mutationFallback: GitMutationResult = { ok: false, error: '桌面端不可用' }
const commitContextFallback: GitCommitContext = {
  ok: false,
  error: '桌面端不可用',
  staged: false,
  files: [],
  patch: '',
  recent: []
}

export const gitService = {
  async repo(dir: string): Promise<GitRepoInfo> {
    const api = gitApi()
    if (!api || !dir) return repoFallback
    try {
      return await api.repo(dir)
    } catch (err) {
      return { ...repoFallback, error: errText(err) }
    }
  },

  /** 把当前目录初始化为 Git 仓库；失败时返回 git 原始 stderr。 */
  async init(dir: string): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api || !dir) return mutationFallback
    try {
      return await api.init(dir)
    } catch (err) {
      return { ...mutationFallback, error: errText(err) }
    }
  },

  async ignored(dir: string): Promise<GitIgnoredResult> {
    const api = gitApi()
    if (!api || !dir) return { ok: false, paths: [] }
    try {
      return await api.ignored(dir)
    } catch (err) {
      return { ok: false, error: errText(err), paths: [] }
    }
  },

  async status(dir: string): Promise<GitStatusResult> {
    const api = gitApi()
    if (!api || !dir) return statusFallback
    try {
      return await api.status(dir)
    } catch (err) {
      return { ...statusFallback, error: errText(err) }
    }
  },

  async blame(
    dir: string,
    rel: string,
    options?: { ignoreWhitespace?: boolean }
  ): Promise<BlameResult> {
    const api = gitApi()
    if (!api || !dir || !rel) return blameFallback
    try {
      return await api.blame(dir, rel, options)
    } catch (err) {
      return { ...blameFallback, error: errText(err) }
    }
  },

  async diff(
    dir: string,
    rel: string,
    options?: { staged?: boolean; context?: number; against?: string }
  ): Promise<GitDiffResult> {
    const api = gitApi()
    if (!api || !dir || !rel) {
      return {
        ok: false,
        error: '桌面端不可用',
        rel,
        staged: !!options?.staged,
        binary: false,
        hunks: [],
        added: 0,
        deleted: 0
      }
    }
    try {
      return await api.diff(dir, rel, options)
    } catch (err) {
      return {
        ok: false,
        error: errText(err),
        rel,
        staged: !!options?.staged,
        binary: false,
        hunks: [],
        added: 0,
        deleted: 0
      }
    }
  },

  /** 二进制图片的左右两侧对比：修改前（基线）与修改后（暂存区/工作区）。 */
  async imageDiff(
    dir: string,
    rel: string,
    options?: { staged?: boolean; against?: string }
  ): Promise<GitImageDiffResult> {
    const api = gitApi()
    if (!api || !dir || !rel) {
      return {
        ok: false,
        error: '桌面端不可用',
        rel,
        before: { dataUrl: null, size: 0 },
        after: { dataUrl: null, size: 0 },
        beforeLabel: options?.against ? options.against.slice(0, 7) : 'HEAD',
        afterLabel: options?.staged ? '暂存区' : '工作区'
      }
    }
    try {
      return await api.imageDiff(dir, rel, options)
    } catch (err) {
      return {
        ok: false,
        error: errText(err),
        rel,
        before: { dataUrl: null, size: 0 },
        after: { dataUrl: null, size: 0 },
        beforeLabel: options?.against ? options.against.slice(0, 7) : 'HEAD',
        afterLabel: options?.staged ? '暂存区' : '工作区'
      }
    }
  },

  async inlineChanges(dir: string, rel: string): Promise<GitInlineChanges> {
    const api = gitApi()
    if (!api || !dir || !rel) return { ok: false, error: '桌面端不可用', added: [], modified: [] }
    try {
      return await api.inlineChanges(dir, rel)
    } catch (err) {
      return { ok: false, error: errText(err), added: [], modified: [] }
    }
  },

  async stage(dir: string, rels: string[]): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.stage(dir, rels)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async unstage(dir: string, rels: string[]): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.unstage(dir, rels)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async discard(dir: string, rels: string[]): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.discard(dir, rels)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async commit(dir: string, input: GitCommitInput): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.commit(dir, input)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async log(
    dir: string,
    options?: { limit?: number; skip?: number; rel?: string; ref?: string }
  ): Promise<GitLogResult> {
    const api = gitApi()
    if (!api) return { ok: false, error: '桌面端不可用', commits: [], hasMore: false }
    try {
      return await api.log(dir, options)
    } catch (err) {
      return { ok: false, error: errText(err), commits: [], hasMore: false }
    }
  },

  async commitDetail(dir: string, oid: string): Promise<GitCommitDetail> {
    const api = gitApi()
    if (!api) return { ok: false, error: '桌面端不可用' }
    try {
      return await api.commitDetail(dir, oid)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  /** 收集生成提交说明的上下文；暂存区优先，其次工作区。 */
  async commitContext(dir: string): Promise<GitCommitContext> {
    const api = gitApi()
    if (!api || !dir) return commitContextFallback
    try {
      return await api.commitContext(dir)
    } catch (err) {
      return { ...commitContextFallback, error: errText(err) }
    }
  },

  async branches(dir: string): Promise<GitBranchListResult> {
    const api = gitApi()
    if (!api) {
      return { ok: false, error: '桌面端不可用', branches: [], detached: false, remotes: [] }
    }
    try {
      return await api.branches(dir)
    } catch (err) {
      return { ok: false, error: errText(err), branches: [], detached: false, remotes: [] }
    }
  },

  async branchOp(dir: string, op: unknown): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.branch(dir, op)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async worktrees(dir: string): Promise<GitWorktreeListResult> {
    const api = gitApi()
    if (!api) return { ok: false, error: '桌面端不可用', worktrees: [] }
    try {
      return await api.worktrees(dir)
    } catch (err) {
      return { ok: false, error: errText(err), worktrees: [] }
    }
  },

  async worktreeOp(dir: string, op: unknown): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.worktree(dir, op)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async remotes(dir: string): Promise<GitRemoteListResult> {
    const api = gitApi()
    if (!api) return { ok: false, error: '桌面端不可用', remotes: [] }
    try {
      return await api.remotes(dir)
    } catch (err) {
      return { ok: false, error: errText(err), remotes: [] }
    }
  },

  async remoteOp(dir: string, op: unknown): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.remote(dir, op)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async stashList(dir: string): Promise<GitStashListResult> {
    const api = gitApi()
    if (!api) return { ok: false, error: '桌面端不可用', entries: [] }
    try {
      return await api.stashList(dir)
    } catch (err) {
      return { ok: false, error: errText(err), entries: [] }
    }
  },

  async stashOp(dir: string, op: unknown): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.stash(dir, op)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async reset(
    dir: string,
    options: { mode: 'soft' | 'mixed' | 'hard'; target?: string }
  ): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.reset(dir, options)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async revert(dir: string, oid: string): Promise<GitMutationResult> {
    const api = gitApi()
    if (!api) return mutationFallback
    try {
      return await api.revert(dir, oid)
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  },

  async backups(dir: string): Promise<GitBackupList> {
    const api = gitApi()
    if (!api) return { ok: false, error: '桌面端不可用', refs: [] }
    try {
      return await api.backups(dir)
    } catch (err) {
      return { ok: false, error: errText(err), refs: [] }
    }
  }
}
