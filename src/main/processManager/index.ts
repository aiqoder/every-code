import { ipcMain } from 'electron'
import {
  ProcessManagerChannel,
  type ProcessTree,
  type ProcessKillRequest
} from '../../shared/processManager'
import type { ProcessManagerBridge } from '../loop/tool/builtin/lib/shell'

/**
 * 「进程管理器」面板的 IPC。
 *
 * 数据直接从 shell 里那张会话/后台任务表来：面板看到的和模型能操作的是同一批进程，
 * 不存在「界面上显示已结束、但模型还握着会话」这种对不上的情况。
 */
/**
 * 通过 Symbol 桥拿进程表：打包和测试加载器都可能让 shell.ts 出现多份，
 * 直接 import 有几率读到空表的那一份。
 */
function bridge(): ProcessManagerBridge | null {
  const bag = globalThis as unknown as Record<symbol, ProcessManagerBridge | undefined>
  return bag[Symbol.for('everycode.processManagerBridge')] ?? null
}

export function registerProcessManager(): void {
  ipcMain.handle(ProcessManagerChannel.tree, () => {
    const api = bridge()
    return api ? api.tree() : ({ root: null, detached: [] } as ProcessTree)
  })
  ipcMain.handle(ProcessManagerChannel.kill, async (_event, raw: unknown) => {
    if (!raw || typeof raw !== 'object') return false
    const request = raw as ProcessKillRequest
    const sessionId = Number(request.sessionId)
    const pgid = Number(request.pgid)
    const api = bridge()
    if (!api) return false
    const pid = Number(request.pid)
    return api.kill({
      sessionId: Number.isFinite(sessionId) && sessionId > 0 ? sessionId : undefined,
      pgid: Number.isFinite(pgid) && pgid > 0 ? pgid : undefined,
      pid: Number.isFinite(pid) && pid > 0 ? pid : undefined,
      tag: typeof request.tag === 'string' ? request.tag : undefined
    })
  })
}
