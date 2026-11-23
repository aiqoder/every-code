import { runGit } from './runner'
import type { GitMutationResult, GitRemote, GitRemoteListResult } from '../../../shared/git'

/**
 * 远端操作。
 *
 * fetch/pull/push 是长网络命令：不设超时（大仓库首次 fetch 可能几分钟），
 * 由 UI 给取消入口；这里不做自动重试，失败直接把 git 原文丢回去，
 * 让用户能看出是 DNS、权限还是非快进。
 */

export async function listRemotes(root: string): Promise<GitRemoteListResult> {
  try {
    const { stdout } = await runGit(root, ['remote', '-v'], { readonly: true })
    const map = new Map<string, GitRemote>()
    for (const line of stdout.split('\n')) {
      const match = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/)
      if (!match) continue
      const name = match[1]
      const url = match[2]
      const entry = map.get(name) || { name, fetchUrl: '', pushUrl: '' }
      if (match[3] === 'fetch') entry.fetchUrl = url
      else entry.pushUrl = url
      map.set(name, entry)
    }
    return { ok: true, remotes: [...map.values()] }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), remotes: [] }
  }
}

export type RemoteAction =
  | { action: 'add'; name: string; url: string }
  | { action: 'set-url'; name: string; url: string }
  | { action: 'remove'; name: string }
  | { action: 'fetch'; remote?: string; prune?: boolean }
  | { action: 'pull'; remote?: string; branch?: string; strategy?: 'ff-only' | 'merge' | 'rebase' }
  | {
      action: 'push'
      remote?: string
      branch?: string
      setUpstream?: boolean
      forceWithLease?: boolean
    }

export async function remoteOp(root: string, op: RemoteAction): Promise<GitMutationResult> {
  const net = { timeout: 600_000 }
  try {
    switch (op.action) {
      case 'add': {
        if (!op.name.trim() || !op.url.trim()) return { ok: false, error: '名称和地址都不能为空' }
        const args = ['remote', 'add', op.name, op.url]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'set-url': {
        const args = ['remote', 'set-url', op.name, op.url]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'remove': {
        const args = ['remote', 'remove', op.name]
        const { stdout, stderr } = await runGit(root, args)
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'fetch': {
        const args = ['fetch']
        if (op.prune !== false) args.push('--prune')
        if (op.remote) args.push(op.remote)
        const { stdout, stderr } = await runGit(root, args, { ...net })
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'pull': {
        // 默认 ff-only：宁可失败让用户选策略，也不自动造合并提交。
        const args = ['pull']
        const strategy = op.strategy || 'ff-only'
        if (strategy === 'ff-only') args.push('--ff-only')
        else if (strategy === 'rebase') args.push('--rebase')
        else args.push('--no-rebase')
        if (op.remote) args.push(op.remote)
        if (op.branch) args.push(op.branch)
        const { stdout, stderr } = await runGit(root, args, { ...net })
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      case 'push': {
        const args = ['push']
        if (op.forceWithLease) args.push('--force-with-lease')
        if (op.setUpstream && op.remote) {
          args.push('-u', op.remote)
          args.push(op.branch || 'HEAD')
        } else {
          if (op.remote) args.push(op.remote)
          if (op.branch) args.push(op.branch)
        }
        const { stdout, stderr } = await runGit(root, args, { ...net })
        return {
          ok: true,
          command: `git ${args.join(' ')}`,
          output: (stdout + stderr).trim() || undefined
        }
      }
      default:
        return { ok: false, error: '不支持的远端操作' }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      command: undefined
    }
  }
}
