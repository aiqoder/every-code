import type { CapabilityLibrary } from '@shared/capability'

/**
 * 本机连接器同步：读能力中心与各智能体目录里的连接器配置，交给主进程连接并 tools/list。
 * 配置只存在用户电脑上，不再拉服务端、也不回传。
 * WS 上线时自动跑一次（复用已有连接）；页面上的「重新连接」走 force。
 */

let syncing: Promise<CapabilityLibrary | null> | null = null

export async function syncMcpAll(force = false): Promise<CapabilityLibrary | null> {
  const api = window.api?.capability
  if (!api?.library) return null
  if (syncing && !force) return syncing
  syncing = api.library(force).then(
    (result) => result.library,
    () => null
  ).finally(() => {
    syncing = null
  })
  return syncing
}
