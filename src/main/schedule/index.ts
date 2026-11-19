import { app, ipcMain } from 'electron'
import { readFileSync } from 'fs'
import { join } from 'path'
import type { LegacyScheduleRead } from '../../shared/schedule'
import { parseLegacySchedules } from './legacyStore'

/** 旧版本定时任务文件：只读，不修改、不删除。 */
export function legacyScheduleFile(): string {
  return join(app.getPath('userData'), 'schedules.json')
}

/** 读取旧版本本地任务，供渲染进程一次性迁移到服务端。 */
export function readLegacySchedules(file = legacyScheduleFile()): LegacyScheduleRead {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // 文件不存在或内容损坏：按没有旧任务处理，不报错。
    return { fileFound: false, filePath: file, tasks: [], invalid: 0, runs: 0 }
  }
  const snapshot = parseLegacySchedules(raw)
  return { fileFound: true, filePath: file, ...snapshot }
}

/**
 * 只注册只读查询接口。旧版本的后台调度（tick/run/finish）不再恢复，
 * 避免两套调度同时执行任务。
 */
export function registerScheduleLegacy(): void {
  ipcMain.handle('schedule:legacy-tasks', () => readLegacySchedules())
}
