import { execFile, type ExecFileException } from 'node:child_process'
import { env as processEnv } from 'node:process'

/**
 * git CLI 执行层。
 *
 * 一律 execFile 传参数数组，绝不拼 shell 字符串；路径作为数组元素传入，避免注入。
 * 每个仓库一条串行队列：写命令排队执行，避免 index.lock 互相打架；只读命令也走
 * 同一队列以保持输出顺序稳定。
 */

const LOCAL_TIMEOUT = 30_000
const MAX_BUFFER = 8 * 1024 * 1024

export class GitError extends Error {
  exitCode: number
  stderr: string
  constructor(message: string, exitCode: number, stderr: string) {
    super(message)
    this.name = 'GitError'
    this.exitCode = exitCode
    this.stderr = stderr
  }
}

export interface GitRunOptions {
  /** 只读命令设置 GIT_OPTIONAL_LOCKS=0，不抢索引锁。 */
  readonly?: boolean
  timeout?: number
  /** 额外环境变量，覆盖默认值。 */
  env?: Record<string, string>
  /**
   * 允许的非零退出码。diff 有差异、merge 有冲突时 git 会以 1 退出，
   * 这些是业务结果而不是故障，由调用方决定怎么读 stdout/stderr。
   */
  allowExitCodes?: number[]
}

export interface GitRunResult {
  stdout: string
  stderr: string
  exitCode: number
}

/** 二进制读取结果：stdout 原样是 Buffer，不做 utf8 解码。 */
export interface GitRunBufferResult {
  stdout: Buffer
  stderr: string
  exitCode: number
}

/** 每仓库一条 Promise 链，串行化所有 git 调用。 */
const queues = new Map<string, Promise<unknown>>()

function baseEnv(readonly: boolean): NodeJS.ProcessEnv {
  return {
    ...processEnv,
    LC_ALL: 'C',
    // 禁止交互式凭据提示，避免弹窗卡住；凭据走 SSH agent / 系统 helper。
    GIT_TERMINAL_PROMPT: '0',
    ...(readonly ? { GIT_OPTIONAL_LOCKS: '0' } : {})
  }
}

function execGit(root: string, args: string[], opts: GitRunOptions): Promise<GitRunResult> {
  const timeout = opts.timeout ?? LOCAL_TIMEOUT
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd: root,
        env: { ...baseEnv(opts.readonly !== false), ...opts.env },
        timeout,
        maxBuffer: MAX_BUFFER,
        encoding: 'utf8',
        windowsHide: true
      },
      (err: ExecFileException | null, stdout: string, stderr: string) => {
        if (err) {
          const exitCode = typeof err.code === 'number' ? err.code : 1
          if (opts.allowExitCodes && opts.allowExitCodes.includes(exitCode)) {
            resolve({ stdout, stderr, exitCode })
            return
          }
          reject(new GitError(stderr.trim() || err.message, exitCode, stderr))
          return
        }
        resolve({ stdout, stderr, exitCode: 0 })
      }
    )
  })
}

/** 同 execGit，但 stdout 保留原始字节，供图片等二进制内容使用。 */
function execGitBuffer(
  root: string,
  args: string[],
  opts: GitRunOptions & { maxBuffer?: number }
): Promise<GitRunBufferResult> {
  const timeout = opts.timeout ?? LOCAL_TIMEOUT
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd: root,
        env: { ...baseEnv(opts.readonly !== false), ...opts.env },
        timeout,
        maxBuffer: opts.maxBuffer ?? MAX_BUFFER,
        encoding: 'buffer',
        windowsHide: true
      },
      (err: ExecFileException | null, stdout: Buffer, stderr: Buffer) => {
        const errText = stderr?.toString('utf8') || ''
        if (err) {
          const exitCode = typeof err.code === 'number' ? err.code : 1
          if (opts.allowExitCodes && opts.allowExitCodes.includes(exitCode)) {
            resolve({ stdout, stderr: errText, exitCode })
            return
          }
          reject(new GitError(errText.trim() || err.message, exitCode, errText))
          return
        }
        resolve({ stdout, stderr: errText, exitCode: 0 })
      }
    )
  })
}

/**
 * 在指定仓库目录执行 git 命令，进入该仓库的串行队列。
 * 抛出的错误是 GitError，`stderr` 可直接回显给 UI。
 */
export function runGit(
  root: string,
  args: string[],
  opts: GitRunOptions = {}
): Promise<GitRunResult> {
  const prior = queues.get(root) ?? Promise.resolve()
  const next = prior.then(
    () => execGit(root, args, opts),
    () => execGit(root, args, opts)
  )
  queues.set(
    root,
    next.catch(() => undefined)
  )
  return next
}

/** 二进制版 runGit：读取 blob 内容时用，避免 utf8 解码把图片弄坏。 */
export function runGitBuffer(
  root: string,
  args: string[],
  opts: GitRunOptions & { maxBuffer?: number } = {}
): Promise<GitRunBufferResult> {
  const prior = queues.get(root) ?? Promise.resolve()
  const next = prior.then(
    () => execGitBuffer(root, args, opts),
    () => execGitBuffer(root, args, opts)
  )
  queues.set(
    root,
    next.catch(() => undefined)
  )
  return next
}

/** 判断目录是否在 git 仓库内（不抛错，供探测使用）。 */
export async function isGitRepo(root: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(root, ['rev-parse', '--is-inside-work-tree'], {
      readonly: true
    })
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}

/** 本机是否装了 git。探测一次后缓存：安装状态不会在进程内反复变化。 */
let gitAvailable: boolean | null = null

export async function hasGit(): Promise<boolean> {
  if (gitAvailable !== null) return gitAvailable
  gitAvailable = await new Promise<boolean>((done) => {
    execFile(
      'git',
      ['--version'],
      { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err) => done(!err)
    )
  })
  return gitAvailable
}
