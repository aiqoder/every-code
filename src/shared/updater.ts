export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available'; version: string; releaseNotes: string }
  | { state: 'not-available'; version: string }
  | { state: 'downloading'; percent: number }
  /** 下载完成，等用户确认安装。macUnsigned 为 true 时是 ad-hoc 签名的 mac 安装包。 */
  | { state: 'downloaded'; version: string; macUnsigned: boolean }
  /** macOS 签名不可用，已准备好手动安装所需的 .app、安装脚本与说明。 */
  | {
      state: 'manual-install'
      version: string
      stagedApp: string
      installer: string
      readme: string
      reason: string
    }
  | { state: 'error'; message: string }

export interface UpdateCheckResult {
  packaged: boolean
  version: string
}

export interface MacManualInstallInfo {
  version: string
  stagedApp: string
  installer: string
  readme: string
}

export type UpdateInstallResult =
  /** 开发模式或没有待安装的更新。 */
  | { kind: 'none' }
  /** 已交给系统安装器 / 后台替换脚本，应用稍后重启。 */
  | { kind: 'installing' }
  /** macOS 签名不可用，已准备手动安装材料，需要引导用户。 */
  | { kind: 'manual'; info: MacManualInstallInfo; reason: string }
