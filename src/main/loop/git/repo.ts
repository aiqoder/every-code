import { stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { GitError, hasGit, isGitRepo, runGit } from './runner'
import type { GitIgnoredResult, GitMutationResult, GitRepoInfo } from '../../../shared/git'

/** 读取一行；命令失败返回空串。 */
async function line(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await runGit(root, args, { readonly: true })
    return stdout.trim()
  } catch {
    return ''
  }
}

/**
 * 在当前目录初始化 Git 仓库（git init）。
 *
 * 只做初始化，不改动已有文件；已经是仓库时 git 会原样返回成功，不报错。
 */
export async function initRepo(root: string): Promise<GitMutationResult> {
  if (!root) return { ok: false, error: '缺少工作目录' }
  const repoRoot = resolve(root)
  try {
    const info = await stat(repoRoot)
    if (!info.isDirectory()) return { ok: false, error: '工作目录不是文件夹' }
  } catch {
    return { ok: false, error: '工作目录不存在' }
  }
  try {
    const { stdout, stderr } = await runGit(repoRoot, ['init'])
    return {
      ok: true,
      command: 'git init',
      output: [stdout, stderr].join('\n').trim()
    }
  } catch (err) {
    if (err instanceof GitError) {
      return { ok: false, command: 'git init', error: err.stderr.trim() || err.message }
    }
    return {
      ok: false,
      command: 'git init',
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

/**
 * 确保新项目是一个 Git 仓库。
 *
 * 只做尽力而为：本机没装 git 时直接跳过，项目目录照常可用；初始化失败也不影响
 * 用户继续写代码，只是没有版本历史可用。调用方不需要处理错误。
 */
export async function ensureRepo(root: string): Promise<void> {
  if (!root) return
  if (!(await hasGit())) return
  const repoRoot = resolve(root)
  try {
    const info = await stat(repoRoot)
    if (!info.isDirectory()) return
  } catch {
    return
  }
  if (await isGitRepo(repoRoot)) return
  await initRepo(repoRoot).catch(() => undefined)
}

/** 远端地址的基本校验：只拦空串和明显不是地址的输入，真正的合法性交给 git。 */
function remoteUrlOk(url: string): boolean {
  const value = url.trim()
  if (!value) return false
  if (/\s/.test(value)) return false
  // https(s):// / ssh:// / git:// / file:// 或 scp 风格的 user@host:path。
  return /^(?:[a-z][a-z0-9+.-]*:\/\/|[^/@\s]+@[^/\s]+:)/i.test(value)
}

/**
 * 把远端仓库克隆到目标目录（git clone <url> <dest>）。
 *
 * dest 由调用方决定（通常是作品根下按项目名生成的新文件夹），父目录必须已存在。
 * 网络命令可能很久，这里不设超时，失败把 git 原文原样回传，让用户能看出是
 * DNS、权限还是仓库不存在。成功时顺带探测一次仓库信息，返回给上层做登记。
 */
export async function cloneRepository(
  url: string,
  dest: string
): Promise<GitMutationResult & { repo?: GitRepoInfo }> {
  const remote = (url || '').trim()
  const target = (dest || '').trim()
  if (!remote) return { ok: false, error: '请填写 Git 地址' }
  if (!target) return { ok: false, error: '缺少克隆目标目录' }
  if (!remoteUrlOk(remote)) return { ok: false, error: 'Git 地址格式不正确' }
  if (!(await hasGit())) return { ok: false, error: '本机没有安装 git，无法克隆仓库' }

  const destAbs = resolve(target)
  try {
    const parent = await stat(dirname(destAbs))
    if (!parent.isDirectory()) return { ok: false, error: '目标位置的上级目录不存在' }
  } catch {
    return { ok: false, error: '目标位置的上级目录不存在' }
  }

  try {
    const { stdout, stderr } = await runGit(dirname(destAbs), ['clone', remote, destAbs], {
      timeout: 600_000
    })
    const repo = await getRepoInfo(destAbs).catch(() => undefined)
    return {
      ok: true,
      command: `git clone ${remote} ${destAbs}`,
      output: (stdout + stderr).trim() || undefined,
      repo
    }
  } catch (err) {
    if (err instanceof GitError) {
      return { ok: false, error: err.stderr.trim() || err.message }
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 探测仓库信息。目录不在仓库内时返回 `isRepo=false`，不抛错。 */
export async function getRepoInfo(root: string): Promise<GitRepoInfo> {
  if (!root) return { ok: false, error: '缺少工作目录', isRepo: false, ahead: 0, behind: 0 }

  const repoRoot = resolve(root)
  const inRepo = await isGitRepo(repoRoot)
  if (!inRepo) return { ok: true, isRepo: false, ahead: 0, behind: 0 }

  try {
    const [gitDir, bare, head, branchRaw, versionRaw] = await Promise.all([
      line(repoRoot, ['rev-parse', '--git-dir']),
      line(repoRoot, ['rev-parse', '--is-bare-repository']),
      line(repoRoot, ['rev-parse', '--short', 'HEAD']),
      line(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
      line(repoRoot, ['--version'])
    ])

    const detached = !(await line(repoRoot, ['symbolic-ref', '-q', 'HEAD']))
    const branch = detached ? '' : branchRaw

    const upstream = await line(repoRoot, [
      'rev-parse',
      '--abbrev-ref',
      '--symbolic-full-name',
      '@{u}'
    ])

    let ahead = 0
    let behind = 0
    if (upstream) {
      const count = await line(repoRoot, ['rev-list', '--left-right', '--count', '@{u}...HEAD'])
      const parts = count.split(/\s+/)
      if (parts.length === 2) {
        behind = Number(parts[0]) || 0
        ahead = Number(parts[1]) || 0
      }
    }

    const version = versionRaw.replace(/^git version\s*/i, '').trim()
    return {
      ok: true,
      isRepo: true,
      gitDir: gitDir ? resolve(repoRoot, gitDir) : undefined,
      head: head || undefined,
      branch,
      detached,
      upstream: upstream || undefined,
      bare: bare === 'true',
      version: version || undefined,
      ahead,
      behind
    }
  } catch (err) {
    const message =
      err instanceof GitError ? err.stderr.trim() : err instanceof Error ? err.message : String(err)
    return { ok: false, error: message, isRepo: true, ahead: 0, behind: 0 }
  }
}

/**
 * 列出被 .gitignore / .git/info/exclude 命中的路径。
 *
 * `--directory` 把整个被忽略的目录折叠成一条（如 `node_modules/`），
 * 避免 node_modules 这种几万文件的重仓把结果撑爆。
 */
export async function ignoredPaths(root: string): Promise<GitIgnoredResult> {
  if (!root) return { ok: false, error: '缺少工作目录', paths: [] }
  try {
    const { stdout } = await runGit(
      root,
      [
        '-c',
        'core.quotepath=false',
        'ls-files',
        '--others',
        '--ignored',
        '--exclude-standard',
        '--directory',
        '-z'
      ],
      { readonly: true }
    )
    const paths = stdout
      .split('\0')
      .map((line) => line.trim())
      .filter(Boolean)
    return { ok: true, paths }
  } catch (err) {
    const message =
      err instanceof GitError ? err.stderr.trim() : err instanceof Error ? err.message : String(err)
    return { ok: false, error: message, paths: [] }
  }
}

/**
 * 一批路径里哪些已被 git 跟踪。
 *
 * `ls-files` 只回 tracked 路径，未跟踪文件不在结果里，正好用来区分
 * 「回退内容」和「物理删除」两种丢弃语义。命令失败时保守返回空集合，
 * 调用方据此不会误删文件。
 */
export async function trackedOf(root: string, rels: string[]): Promise<Set<string>> {
  if (!rels.length) return new Set()
  try {
    const { stdout } = await runGit(
      root,
      ['-c', 'core.quotepath=false', 'ls-files', '--', ...rels],
      {
        readonly: true
      }
    )
    return new Set(
      stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    )
  } catch {
    return new Set()
  }
}
