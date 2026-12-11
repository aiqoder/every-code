import { createHash, randomUUID } from 'crypto'
import { existsSync, readFileSync } from 'fs'
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type { PtyLike } from '../terminal/session'

/**
 * ssh2 → PtyLike 适配层。
 *
 * 注册表（main/terminal/session）只认 write/resize/kill 三件事的 proc；
 * 这里把 ssh2 的 shell stream 包成同构对象，SSH 会话由此挂进同一张会话表，
 * 与本地 shell 共用页签、回放、AI 工具。
 *
 * 连接语义：
 * - 认证失败 / 网络不通 → 抛带原因的中文错误，直接显示在页签创建失败提示里
 * - 主机指纹：TOFU——expected 为空时接受并记录；不匹配直接拒绝（防中间人）
 * - keepalive 15s，防 NAT 静默断连
 * - 数据/退出事件在 start() 之后才按会话 id 转发（SSH 会话没有历史输出，
 *   登记前产生的数据丢弃没有损失）
 */

export interface SshAuth {
  authType: 'password' | 'key'
  password?: string
  keyPath?: string
  keyPassphrase?: string
}

export interface SshConnectOptions {
  profile: { id?: string; name: string; host: string; port: number; username: string }
  auth: SshAuth
  cols: number
  rows: number
  /** 已记录的主机指纹；空表示首次连接（TOFU 接受并回传指纹） */
  expectedFingerprint?: string
}

export interface SshConnection {
  /** 预生成的会话 id：注册表 create 用它，事件转发也按它上报 */
  sessionId: string
  proc: PtyLike
  /** 底层 ssh2 连接：shell_file 用它开 SFTP 通道，与 shell 通道共用一条连接 */
  client: Client
  /** 在现有连接上开一条 SFTP 通道（多 channel，互不影响 shell） */
  openSftp(): Promise<SFTPWrapper>
  profile: { id?: string; name: string; host: string; port: number; username: string }
  /** 本次握手拿到的主机指纹；首次连接时由调用方持久化到 profile */
  fingerprint?: string
  /** 远端 SSH banner（有就带回来） */
  banner?: string
  /** 注册表登记完成后调用：开始转发数据与退出事件 */
  start(handlers: {
    onData(id: string, chunk: string): void
    onExit(id: string, code: number): void
  }): void
}

function fingerprintOf(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64')}`
}

function authErrorMessage(err: Error): string {
  const text = err.message || String(err)
  if (/HOST_FINGERPRINT_MISMATCH/.test(text)) {
    return `主机指纹不匹配。为防中间人攻击已拒绝连接；确认服务器变更后，请到 SSH 维护页删除该服务器重新添加。`
  }
  if (/authentication/i.test(text)) return '认证失败：用户名、密码或私钥不正确'
  if (/ECONNREFUSED/.test(text)) return '连接被拒绝：目标端口没有 SSH 服务在监听'
  if (/ENOTFOUND|getaddrinfo/i.test(text)) return '主机名无法解析，请检查地址'
  if (/ETIMEDOUT|EHOSTUNREACH/.test(text)) return '连接超时或主机不可达'
  if (/readyTimeout|timed out/i.test(text)) return '连接超时：主机无响应（检查地址、端口和网络）'
  return `连接失败：${text}`
}

export async function sshConnect(options: SshConnectOptions): Promise<SshConnection> {
  const sessionId = randomUUID()
  const conn = new Client()
  let fingerprint: string | undefined
  let banner: string | undefined
  let ready = false
  let fingerprintMismatch = false
  let exitCode = 0
  let exited = false
  let handlers: {
    onData(id: string, chunk: string): void
    onExit(id: string, code: number): void
  } | null = null

  const fingerprintError = (): Error =>
    new Error(
      '主机指纹不匹配。为防中间人攻击已拒绝连接；确认服务器变更后，请到 SSH 维护页删除该服务器重新添加。'
    )
  const failWith = (err: Error): Error => {
    if (fingerprintMismatch) return fingerprintError()
    return new Error(authErrorMessage(err))
  }

  const readyPromise = new Promise<void>((resolve, reject) => {
    conn.once('ready', () => resolve())
    conn.once('error', (err: Error) => {
      if (!ready) reject(failWith(err))
    })
    conn.once('close', () => {
      if (!ready && !exited) reject(failWith(new Error('连接在握手完成前关闭')))
    })
  })

  conn.on('banner', (message: string) => {
    banner = message
  })

  const config: ConnectConfig = {
    host: options.profile.host,
    port: options.profile.port || 22,
    username: options.profile.username,
    keepaliveInterval: 15_000,
    readyTimeout: 20_000,
    // hostVerifier 的第一个参数就是原始主机公钥（Buffer）；不设 hostHash 就没有哈希包装
    hostVerifier: (hostKey: Buffer) => {
      fingerprint = fingerprintOf(hostKey)
      if (!options.expectedFingerprint) return true // TOFU：首次接受
      if (options.expectedFingerprint === fingerprint) return true
      fingerprintMismatch = true
      return false
    }
  }
  if (options.auth.authType === 'key' || (!options.auth.password && options.auth.keyPath)) {
    const keyPath = options.auth.keyPath
    if (!keyPath || !existsSync(keyPath)) {
      conn.end()
      throw new Error(`私钥文件不存在：${keyPath ?? '（未填写）'}`)
    }
    try {
      config.privateKey = readFileSync(keyPath)
    } catch (err) {
      conn.end()
      throw new Error(`私钥读取失败：${err instanceof Error ? err.message : String(err)}`, {
        cause: err
      })
    }
    if (options.auth.keyPassphrase) config.passphrase = options.auth.keyPassphrase
  } else {
    config.password = options.auth.password
  }

  try {
    conn.connect(config)
    await readyPromise
  } catch (err) {
    conn.end()
    if (fingerprintMismatch) throw fingerprintError()
    throw err
  }
  ready = true

  // 会话层：ready 之后出错按 exit 255 处理，不再走 throw 路径
  const shell = await new Promise<ClientChannel>((resolve, reject) => {
    conn.shell(
      { term: 'xterm-256color', cols: options.cols, rows: options.rows },
      (err, stream) => {
        if (err) reject(new Error(authErrorMessage(err)))
        else resolve(stream)
      }
    )
  })

  const finish = (code: number): void => {
    if (exited) return
    exited = true
    if (handlers) handlers.onExit(sessionId, code)
  }

  shell.on('data', (chunk: Buffer) => {
    if (handlers && !exited) handlers.onData(sessionId, chunk.toString('utf8'))
  })
  shell.on('close', () => finish(exitCode))
  shell.on('error', () => finish(exitCode || 255))
  conn.once('close', () => finish(exitCode || 255))
  conn.once('error', () => finish(255))

  const proc: PtyLike = {
    // SSH 会话没有本地进程号：-1 占位，进程管理器按来源跳过
    pid: -1,
    write: (data) => {
      try {
        shell.write(data)
      } catch {
        // 流已关闭
      }
    },
    resize: (cols, rows) => {
      try {
        shell.setWindow(rows, cols, 0, 0)
      } catch {
        // 流已关闭
      }
    },
    kill: () => {
      exitCode = exitCode || 255
      try {
        shell.close()
      } catch {
        // 已关闭
      }
      try {
        conn.end()
      } catch {
        // 已关闭
      }
      finish(exitCode)
    }
  }

  return {
    sessionId,
    proc,
    client: conn,
    openSftp: () =>
      new Promise<SFTPWrapper>((resolve, reject) => {
        conn.sftp((err, sftp) => {
          if (err) reject(new Error(authErrorMessage(err)))
          else resolve(sftp)
        })
      }),
    profile: options.profile,
    fingerprint,
    banner,
    start(next) {
      handlers = next
    }
  }
}
