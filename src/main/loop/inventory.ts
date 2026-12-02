import { arch, platform, release } from 'os'
import type { LoopSystemInfo } from '../../shared/loop'

/**
 * 本机运行环境。os 用 Node/Electron 的平台名（darwin / win32 / linux），
 * 展示文案与中文名称由服务端负责，客户端只报事实。
 * osVersion 优先用 Electron 的系统版本（macOS 14.5.0、Windows 10.0.x），
 * 拿不到时退回内核版本。
 */
export function systemInfo(): LoopSystemInfo {
  return { os: platform(), osVersion: readOSVersion(), arch: arch() }
}

function readOSVersion(): string {
  const proc = process as NodeJS.Process & { getSystemVersion?: () => string }
  try {
    const version = String(proc.getSystemVersion?.() ?? '').trim()
    if (version) return version
  } catch {
    // 个别平台没有这个 API，退回内核版本
  }
  try {
    return release()
  } catch {
    return ''
  }
}
