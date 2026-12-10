/**
 * SSH：主进程与渲染层共用的通道名、请求/响应类型。
 *
 * 配置存在 userData/ssh-profiles.json；机密（密码、私钥口令）用 safeStorage
 * 加密后落盘，列表接口永远只回 SshProfile（hasSecret 只告诉前端「已存凭据」，
 * 明文不出主进程）。连接本身复用 terminal:create（带 sshProfileId），
 * SSH 会话与本地 shell 会话共用同一套页签和 AI 工具。
 */

export const SshChannel = {
  /** 列出全部配置（无机密） */
  list: 'ssh:list',
  /** 新建/更新配置；机密字段只在传入时落盘，不传不覆盖 */
  save: 'ssh:save',
  /** 删除配置（不杀正在连接的会话） */
  delete: 'ssh:delete',
  /** 连接测试：成功返回 banner 与指纹，失败返回人话错误 */
  test: 'ssh:test'
} as const

export interface SshProfile {
  id: string
  /** 展示名，终端页签标题用它 */
  name: string
  host: string
  port: number
  username: string
  authType: 'password' | 'key'
  /** authType=key：私钥文件路径 */
  keyPath?: string
  /** 只告诉渲染层「已存凭据」，永不回传明文 */
  hasSecret: boolean
  createdAt: number
  lastConnectedAt?: number
  /** 首次连接确认过的主机指纹（SHA256 base64），之后不匹配即拒绝（TOFU） */
  hostFingerprint?: string
}

export interface SshSaveRequest {
  /** 传了就是更新，不传新建 */
  id?: string
  name: string
  host: string
  port?: number
  username: string
  authType: 'password' | 'key'
  keyPath?: string
  /** 明文只在保存/测试的请求里出现一次，落盘前加密 */
  password?: string
  keyPassphrase?: string
}

export interface SshTestResult {
  ok: boolean
  /** 远端 SSH banner，成功时返回 */
  banner?: string
  /** 本次握手拿到的主机指纹 */
  fingerprint?: string
  error?: string
}
