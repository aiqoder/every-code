import { ipcMain } from 'electron'
import { GitChannel } from '../../../shared/git'
import { inside } from '../editorFs'
import { blameFile } from './blame'
import { branchOp, listBranches, type BranchAction } from './branch'
import { commit, discardFiles, stageFiles, unstageFiles } from './commit'
import { commitContext } from './context'
import { diffFile, inlineChanges, type DiffOptions } from './diff'
import { imageDiff, isImagePath } from './image'
import { listBackups } from './guard'
import { gitCommitDetail, gitLog, type LogOptions } from './log'
import { listRemotes, remoteOp, type RemoteAction } from './remote'
import { getRepoInfo, ignoredPaths, initRepo } from './repo'
import { revertOp, resetOp, type ResetOptions } from './reset'
import { listStash, stashOp, type StashAction } from './stash'
import { getStatus } from './status'
import { listWorktrees, worktreeOp, type WorktreeAction } from './worktree'
import { GitError } from './runner'

/**
 * Git 功能 IPC。主进程独占执行本机 git CLI，渲染层只发结构化白名单请求；
 * 路径参数先做根目录前缀校验，防符号链接逃逸。
 */

function rootOf(value: unknown): string {
  return String(value || '')
}

/** 相对路径统一校验：必须落在根目录内。 */
function relOk(root: string, rel: string): boolean {
  return !!root && !!rel && !!inside(root, rel)
}

/** 多选路径里任意一条越界就整批拒绝，避免「部分成功了」的模糊状态。 */
function relsOk(root: string, rels: string[]): boolean {
  return rels.length > 0 && rels.every((rel) => relOk(root, rel))
}

/** 统一把抛出的异常收成 GitMutationResult。 */
function catchMutation(err: unknown): { ok: false; error: string } {
  if (err instanceof GitError) return { ok: false, error: err.stderr.trim() || err.message }
  return { ok: false, error: err instanceof Error ? err.message : String(err) }
}

export function registerGitIpc(): void {
  ipcMain.handle(GitChannel.repo, (_event, root: string) => getRepoInfo(rootOf(root)))

  ipcMain.handle(GitChannel.init, (_event, root: string) => initRepo(rootOf(root)))

  ipcMain.handle(GitChannel.status, (_event, root: string) => getStatus(rootOf(root)))

  ipcMain.handle(GitChannel.ignored, (_event, root: string) => ignoredPaths(rootOf(root)))

  ipcMain.handle(
    GitChannel.blame,
    (_event, root: string, rel: string, opts?: { ignoreWhitespace?: boolean }) => {
      const rootDir = rootOf(root)
      const relPath = String(rel || '')
      if (!relOk(rootDir, relPath)) {
        return { ok: false, error: '路径越界或不存在', tracked: false, lines: [] }
      }
      return blameFile(rootDir, relPath, opts || {})
    }
  )

  ipcMain.handle(GitChannel.diff, (_event, root: string, rel: string, opts?: DiffOptions) => {
    const rootDir = rootOf(root)
    const relPath = String(rel || '')
    if (!relOk(rootDir, relPath)) {
      return {
        ok: false,
        error: '路径越界或不存在',
        rel: relPath,
        staged: !!opts?.staged,
        binary: false,
        hunks: [],
        added: 0,
        deleted: 0
      }
    }
    return diffFile(rootDir, relPath, opts || {})
  })

  ipcMain.handle(GitChannel.imageDiff, (_event, root: string, rel: string, opts?: DiffOptions) => {
    const rootDir = rootOf(root)
    const relPath = String(rel || '')
    if (!relOk(rootDir, relPath)) {
      return {
        ok: false,
        error: '路径越界或不存在',
        rel: relPath,
        before: { dataUrl: null, size: 0 },
        after: { dataUrl: null, size: 0 },
        beforeLabel: 'HEAD',
        afterLabel: '工作区'
      }
    }
    if (!isImagePath(relPath)) {
      return {
        ok: false,
        error: '不是图片文件',
        rel: relPath,
        before: { dataUrl: null, size: 0 },
        after: { dataUrl: null, size: 0 },
        beforeLabel: 'HEAD',
        afterLabel: '工作区'
      }
    }
    return imageDiff(rootDir, relPath, {
      staged: !!opts?.staged,
      against: opts?.against
    })
  })

  ipcMain.handle(GitChannel.inlineChanges, (_event, root: string, rel: string) => {
    const rootDir = rootOf(root)
    const relPath = String(rel || '')
    if (!relOk(rootDir, relPath)) {
      return { ok: false, error: '路径越界或不存在', added: [], modified: [] }
    }
    return inlineChanges(rootDir, relPath)
  })

  ipcMain.handle(GitChannel.stage, async (_event, root: string, rels: string[]) => {
    const list = Array.isArray(rels) ? rels.map(String) : []
    if (!relsOk(rootOf(root), list)) return { ok: false, error: '路径越界或不存在' }
    return stageFiles(rootOf(root), list)
  })

  ipcMain.handle(GitChannel.unstage, async (_event, root: string, rels: string[]) => {
    const list = Array.isArray(rels) ? rels.map(String) : []
    if (!relsOk(rootOf(root), list)) return { ok: false, error: '路径越界或不存在' }
    return unstageFiles(rootOf(root), list)
  })

  ipcMain.handle(GitChannel.discard, async (_event, root: string, rels: string[]) => {
    const list = Array.isArray(rels) ? rels.map(String) : []
    if (!relsOk(rootOf(root), list)) return { ok: false, error: '路径越界或不存在' }
    return discardFiles(rootOf(root), list)
  })

  ipcMain.handle(
    GitChannel.commit,
    async (
      _event,
      root: string,
      input: { message: string; amend?: boolean; signoff?: boolean; allowEmpty?: boolean }
    ) => {
      const rootDir = rootOf(root)
      if (!rootDir) return { ok: false, error: '缺少工作目录' }
      if (!input || typeof input.message !== 'string') return { ok: false, error: '缺少提交信息' }
      return commit(rootDir, {
        message: input.message,
        amend: !!input.amend,
        signoff: !!input.signoff,
        allowEmpty: !!input.allowEmpty
      })
    }
  )

  ipcMain.handle(GitChannel.log, (_event, root: string, opts?: LogOptions) =>
    gitLog(rootOf(root), opts || {})
  )

  // 生成提交说明前的只读收集：暂存区优先，其次工作区。不做路径白名单，
  // 文件清单完全来自 status，不接受渲染层传路径。
  ipcMain.handle(GitChannel.commitContext, (_event, root: string) => commitContext(rootOf(root)))

  ipcMain.handle(GitChannel.commitDetail, (_event, root: string, oid: string) =>
    gitCommitDetail(rootOf(root), String(oid || ''))
  )

  ipcMain.handle(GitChannel.branch, async (_event, root: string, op?: BranchAction) => {
    const rootDir = rootOf(root)
    if (!op) return listBranches(rootDir)
    if (typeof op !== 'object') return { ok: false, error: '缺少分支操作' }
    try {
      return await branchOp(rootDir, op)
    } catch (err) {
      return catchMutation(err)
    }
  })

  ipcMain.handle(GitChannel.worktree, async (_event, root: string, op?: WorktreeAction) => {
    const rootDir = rootOf(root)
    if (!op) return listWorktrees(rootDir)
    try {
      return await worktreeOp(rootDir, op)
    } catch (err) {
      return catchMutation(err)
    }
  })

  ipcMain.handle(GitChannel.remote, async (_event, root: string, op?: RemoteAction) => {
    const rootDir = rootOf(root)
    if (!op) return listRemotes(rootDir)
    try {
      return await remoteOp(rootDir, op)
    } catch (err) {
      return catchMutation(err)
    }
  })

  ipcMain.handle(GitChannel.stash, async (_event, root: string, op?: StashAction) => {
    const rootDir = rootOf(root)
    if (!op) return listStash(rootDir)
    try {
      return await stashOp(rootDir, op)
    } catch (err) {
      return catchMutation(err)
    }
  })

  ipcMain.handle(GitChannel.reset, async (_event, root: string, opts?: ResetOptions) => {
    const rootDir = rootOf(root)
    if (!opts || !opts.mode) return { ok: false, error: '缺少重置模式' }
    try {
      return await resetOp(rootDir, opts)
    } catch (err) {
      return catchMutation(err)
    }
  })

  ipcMain.handle(GitChannel.revert, async (_event, root: string, oid: string) => {
    try {
      return await revertOp(rootOf(root), String(oid || ''))
    } catch (err) {
      return catchMutation(err)
    }
  })

  // 恢复入口：列出本模块留下的备份引用。
  ipcMain.handle(GitChannel.backups, (_event, root: string) => listBackups(rootOf(root)))
}
