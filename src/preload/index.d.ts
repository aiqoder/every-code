import { ElectronAPI } from '@electron-toolkit/preload'
import type {
  LoopAgentHome,
  LoopInventory,
  LoopMessage,
  LoopPackage,
  LoopProxyFrame,
  WorkspaceEntry
} from '../shared/loop'
import type { UpdateCheckResult, UpdateStatus } from '../shared/updater'
import type { LegacyScheduleRead } from '../shared/schedule'

export interface DesktopApi {
  loop: {
    dispatch: (message: LoopMessage) => Promise<LoopMessage>
    startHttpProxy: (
      key: string,
      payload: { url: string; method: string; headers?: Record<string, string>; body?: string }
    ) => Promise<void>
    cancelHttpProxy: (key: string) => void
    onHttpProxyFrame: (
      cb: (key: string, frame: LoopProxyFrame | null, done: boolean) => void
    ) => () => void
    getWorkspace: () => Promise<string>
    defaultWorkspace: () => Promise<string>
    listWorkspaceEntries: () => Promise<WorkspaceEntry[]>
    setWorkspace: (path: string) => Promise<string>
    setWorkspaceName: (path: string, name: string) => Promise<WorkspaceEntry[]>
    clearWorkspace: () => Promise<void>
    pickDirectory: () => Promise<string>
    isDirectory: (path: string) => Promise<boolean>
    gitRemote: (path: string) => Promise<string>
    listInventory: () => Promise<LoopInventory>
    listAgentHome: () => Promise<LoopAgentHome>
    installPackage: (filePath?: string, extraReserved?: string[]) => Promise<LoopPackage | null>
    uninstallPackage: (id: string) => Promise<void>
    getPackageEnv: (id: string) => Promise<Record<string, string>>
    savePackageEnv: (id: string, values: Record<string, string>) => Promise<LoopPackage>
    clearPackageEnv: (id: string) => Promise<LoopPackage>
    setPackageRemoteId: (id: string, remoteId: number) => Promise<LoopPackage>
    /** 保存选装的服务端预定义工具；不传 names 表示恢复默认名单。 */
    setPackagePredefinedTools: (id: string, names?: string[]) => Promise<LoopPackage>
    openToolsDir: () => Promise<void>
  }
  files: {
    pathForFile: (file: File) => string
  }
  schedule: {
    legacyTasks: () => Promise<LegacyScheduleRead>
  }
  updater: {
    version: () => Promise<string>
    check: () => Promise<UpdateCheckResult>
    download: () => Promise<boolean>
    install: () => Promise<void>
    onStatus: (cb: (status: UpdateStatus) => void) => () => void
  }
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: DesktopApi
  }
}
