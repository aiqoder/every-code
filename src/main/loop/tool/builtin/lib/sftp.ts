import * as fs from 'fs'

/**
 * SFTP 原语：把 ssh2 的 SFTPWrapper 收窄成可注入的小接口，Promise 化四个动作
 * （上传 / 下载 / 列目录 / 建目录），并统一超时与中文错误。
 *
 * 不 import electron、不碰注册表——测试里用假 client 就能跑，真实调用由
 * shellFile.ts 注入 bridge.sftpForSession() 拿到的 SFTPWrapper。
 */

export interface SftpEntryAttrs {
  isDirectory(): boolean
  isSymbolicLink?(): boolean
  size: number
  mtime: number
}

export interface SftpEntry {
  filename: string
  attrs: SftpEntryAttrs
}

export interface SftpLike {
  fastPut(
    local: string,
    remote: string,
    opts: { step?(total: number, transferred: number, fsize: number): void },
    cb: (err?: Error | null) => void
  ): void
  fastGet(
    remote: string,
    local: string,
    opts: { step?(total: number, transferred: number, fsize: number): void },
    cb: (err?: Error | null) => void
  ): void
  readdir(
    path: string,
    cb: (err: Error | undefined | null, list: SftpEntry[] | false) => void
  ): void
  mkdir(path: string, cb: (err?: Error | null) => void): void
  stat(path: string, cb: (err: Error | undefined | null, stats: SftpEntryAttrs) => void): void
  end?(): void
}

export class SftpTimeoutError extends Error {
  constructor(action: string, ms: number) {
    super(`${action}超时（${Math.round(ms / 1000)} 秒），已断开该次 SFTP 通道`)
    this.name = 'SftpTimeoutError'
  }
}

/** 把 ssh2/系统错误翻成一句可展示的中文。 */
export function sftpErrorText(err: unknown, action: string, pathHint?: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const code = (err as { code?: unknown } | null)?.code
  const suffix = pathHint ? `（${pathHint}）` : ''
  if (code === 2 || /no such file/i.test(raw)) return `${action}失败：路径不存在${suffix}`
  if (code === 3 || /permission denied/i.test(raw)) return `${action}失败：权限不足${suffix}`
  if (code === 6 || code === 7 || /connection lost|not connected/i.test(raw)) {
    return `${action}失败：SSH 连接已断开${suffix}`
  }
  if (code === 8 || /not supported|unsupported/i.test(raw)) {
    return `${action}失败：服务器不支持该 SFTP 操作${suffix}`
  }
  if (code === 4 || /failure/i.test(raw)) return `${action}失败：远端操作失败${suffix}`
  if (/ETIMEDOUT|timeout/i.test(raw) && !(err instanceof SftpTimeoutError)) {
    return `${action}失败：连接超时${suffix}`
  }
  return `${action}失败：${raw || '未知错误'}${suffix}`
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  action: string,
  onTimeout?: () => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        onTimeout?.()
      } catch {
        // 断流失败不影响报错
      }
      reject(new SftpTimeoutError(action, ms))
    }, ms)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

export interface TransferResult {
  bytes: number
  ms: number
}

/** 上传本地文件到远端。 */
export async function sftpPut(
  sftp: SftpLike,
  localAbs: string,
  remote: string,
  timeoutMs: number
): Promise<TransferResult> {
  const size = statLocalSize(localAbs, '上传')
  const started = Date.now()
  let transferred = 0
  const run = new Promise<void>((resolve, reject) => {
    sftp.fastPut(
      localAbs,
      remote,
      {
        step: (total) => {
          transferred = total
        }
      },
      (err) => (err ? reject(err) : resolve())
    )
  })
  await withTimeout(run, timeoutMs, '上传', () => sftp.end?.()).catch((err) => {
    throw new Error(sftpErrorText(err, '上传', remote))
  })
  return { bytes: transferred || size, ms: Date.now() - started }
}

/** 从远端下载文件到本地绝对路径。 */
export async function sftpGet(
  sftp: SftpLike,
  remote: string,
  localAbs: string,
  timeoutMs: number
): Promise<TransferResult> {
  const started = Date.now()
  let transferred = 0
  const run = new Promise<void>((resolve, reject) => {
    sftp.fastGet(
      remote,
      localAbs,
      {
        step: (total) => {
          transferred = total
        }
      },
      (err) => (err ? reject(err) : resolve())
    )
  })
  await withTimeout(run, timeoutMs, '下载', () => sftp.end?.()).catch((err) => {
    throw new Error(sftpErrorText(err, '下载', remote))
  })
  const bytes = transferred || statLocalSize(localAbs, '下载')
  return { bytes, ms: Date.now() - started }
}

export interface ListResult {
  entries: Array<{ name: string; type: 'dir' | 'file' | 'link'; size: number; mtime: number }>
  truncated: boolean
  total: number
}

/** 列远端目录；超过 limit 条只保留前 limit 条并标 truncated。 */
export async function sftpList(
  sftp: SftpLike,
  remote: string,
  limit: number,
  timeoutMs: number
): Promise<ListResult> {
  const run = new Promise<SftpEntry[]>((resolve, reject) => {
    sftp.readdir(remote, (err, list) => {
      if (err) return reject(err)
      resolve(Array.isArray(list) ? list : [])
    })
  })
  const list = await withTimeout(run, timeoutMs, '列目录', () => sftp.end?.()).catch((err) => {
    throw new Error(sftpErrorText(err, '列目录', remote))
  })
  const sorted = list
    .map((entry) => {
      const attrs = entry.attrs
      const type: 'dir' | 'file' | 'link' = attrs.isDirectory()
        ? 'dir'
        : attrs.isSymbolicLink?.()
          ? 'link'
          : 'file'
      return { name: entry.filename, type, size: attrs.size, mtime: attrs.mtime }
    })
    .sort((a, b) => {
      if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  return {
    entries: sorted.slice(0, limit),
    truncated: sorted.length > limit,
    total: sorted.length
  }
}

/** 递归建目录：逐级 stat，不存在就 mkdir；已存在则跳过。 */
export async function sftpMkdir(
  sftp: SftpLike,
  remote: string,
  recursive: boolean,
  timeoutMs: number
): Promise<{ created: number }> {
  const normalized = remote.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized) throw new Error('mkdir 失败：remote_path 不能为空')
  const segments = normalized.split('/').filter(Boolean)
  // 绝对路径从根开始拼，否则按「当前目录下的相对路径」逐级拼
  const parts = normalized.startsWith('/') ? ['', ...segments] : segments
  let created = 0
  for (let i = 1; i <= parts.length; i += 1) {
    const target = parts.slice(0, i).join('/') || '/'
    const exists = await dirExists(sftp, target, timeoutMs)
    if (exists) continue
    if (i < parts.length && !recursive) {
      throw new Error(`mkdir 失败：上级目录不存在（${target}）。请传 recursive:true 逐级创建`)
    }
    await mkdirOne(sftp, target, timeoutMs)
    created += 1
  }
  return { created }
}

function dirExists(sftp: SftpLike, path: string, timeoutMs: number): Promise<boolean> {
  const run = new Promise<boolean>((resolve) => {
    sftp.stat(path, (err, stats) => {
      if (err) return resolve(false)
      resolve(Boolean(stats?.isDirectory?.()))
    })
  })
  return withTimeout(run, timeoutMs, '检查目录', () => sftp.end?.())
}

function mkdirOne(sftp: SftpLike, path: string, timeoutMs: number): Promise<void> {
  const run = new Promise<void>((resolve, reject) => {
    sftp.mkdir(path, (err) => {
      if (err) reject(err)
      else resolve()
    })
  })
  return withTimeout(run, timeoutMs, '建目录', () => sftp.end?.()).catch((err) => {
    throw new Error(sftpErrorText(err, '建目录', path))
  })
}

function statLocalSize(path: string, action: string): number {
  try {
    return fs.statSync(path).size
  } catch {
    throw new Error(`${action}失败：本地文件不存在或不可读（${path}）`)
  }
}
