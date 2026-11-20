import { app } from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join, resolve } from 'path'

/**
 * 运行通道。打包后是正式版，electron-vite dev / preview 是开发版。
 *
 * 两个通道必须是两套应用身份：app 名称、userData 目录、本机数据根目录、默认
 * 工作目录都分开。Electron 的单实例锁落在 userData 目录上，userData 一分开，
 * 开发版和正式版就各锁各的——每个通道全局只能开一个，两个通道可以同时开，
 * 而且不会互相改写对方的本地数据。
 */
export type AppChannel = 'dev' | 'prod'

/** 测试可以设置 EVERYCODE_CHANNEL 固定通道；没有 isPackaged 的替身按正式版处理。 */
export function appChannel(): AppChannel {
  const override = (process.env.EVERYCODE_CHANNEL || '').trim().toLowerCase()
  if (override === 'dev' || override === 'prod') return override
  const packaged = (app as { isPackaged?: boolean }).isPackaged
  // 只有明确「未打包」才是开发版。
  return packaged === false ? 'dev' : 'prod'
}

export function isDevChannel(): boolean {
  return appChannel() === 'dev'
}

/** 应用名：菜单、Dock 和默认 userData 目录名都用它。 */
export function appDisplayName(): string {
  return isDevChannel() ? 'Every Buddy Dev' : 'Every Buddy'
}

/** userData 目录，单实例锁就落在这里。两个通道必须是不同的目录。 */
export function userDataDir(): string {
  return join(app.getPath('appData'), appDisplayName())
}

/** Windows 通知和任务栏分组用的应用编号。 */
export function appUserModelId(): string {
  return isDevChannel() ? 'com.everycode.desktop.dev' : 'com.everycode.desktop'
}

/** 本机数据根目录名（~/.every-buddy）。开发版单独一份，避免和正式版抢同一份插件数据。 */
export function localDataDirName(): string {
  return isDevChannel() ? '.every-buddy-dev' : '.every-buddy'
}

/** 默认工作目录名（~/EveryBuddy）。开发版用另一个目录，两个版本不落到同一批文件上。 */
export function defaultWorkspaceDirName(): string {
  return isDevChannel() ? 'EveryBuddy-Dev' : 'EveryBuddy'
}

/**
 * 必须在 app ready 之前调用，而且要早于任何一次 userData 读写和
 * requestSingleInstanceLock()：单实例锁按 userData 目录区分。
 */
export function prepareAppPaths(): void {
  const dir = userDataDir()
  mkdirSync(dir, { recursive: true })
  app.setName(appDisplayName())
  app.setPath('userData', dir)
  if (isDevChannel()) migrateLegacyDevState(dir)
  migrateLegacyDataDir()
}

/**
 * 旧开发版没有区分通道：Electron 默认用 package.json 的 name，数据落在
 * appData/desktop。第一次按新通道启动时把这份搬（复制）过来，之后两边再各自
 * 独立。正式版的数据不参与这次迁移。
 *
 * 只复制一次：目标已存在就不再动，避免覆盖开发版后来的改动。
 */
function migrateLegacyDevState(userData: string): void {
  const legacyUserData = join(app.getPath('appData'), 'desktop')
  if (legacyUserData !== userData && existsSync(legacyUserData)) {
    // 登录态、界面偏好、旧定时任务记录；缓存目录不搬。
    for (const name of ['Local Storage', 'IndexedDB', 'Network', 'Preferences', 'schedules.json']) {
      const from = join(legacyUserData, name)
      const to = join(userData, name)
      if (!existsSync(from) || existsSync(to)) continue
      try {
        cpSync(from, to, { recursive: true, force: false, errorOnExist: false })
      } catch {
        // 迁移失败不影响启动，缺的东西按默认值走。
      }
    }
    migrateWorkspaceState(
      join(legacyUserData, 'loop-workspace.json'),
      join(userData, 'loop-workspace.json')
    )
  }
}

/**
 * 本机数据根目录从 ~/.every-buddy 改名为 ~/.every-buddy。旧目录第一次启动时
 * 复制到新目录，之后两边各管各的；开发版先找自己的旧目录，没有再退回旧的
 * 通用目录。
 *
 * EVERYCODE_HOME 指向自定义目录时，调用方自己管理数据，不搬。
 */
function migrateLegacyDataDir(): void {
  if ((process.env.EVERYCODE_HOME || '').trim()) return
  const target = join(homedir(), localDataDirName())
  if (existsSync(target)) return
  const legacyNames = isDevChannel() ? ['.every-code-dev', '.every-code'] : ['.every-code']
  for (const name of legacyNames) {
    const from = join(homedir(), name)
    if (!existsSync(from)) continue
    try {
      cpSync(from, target, { recursive: true, force: false, errorOnExist: false })
      return
    } catch {
      // 迁移是可选的便利，不是启动前提。
    }
  }
}

/**
 * 工作目录记录：照搬历史目录，但把旧的默认目录 ~/EveryBuddy 丢掉，
 * 让开发版回落到自己的默认目录 ~/EveryBuddy-Dev。否则迁移完两边还是同一份文件。
 */
function migrateWorkspaceState(from: string, to: string): void {
  if (!existsSync(from) || existsSync(to)) return
  try {
    const parsed = JSON.parse(readFileSync(from, 'utf8')) as {
      root?: unknown
      history?: unknown
      names?: unknown
    }
    const legacyDefault = resolve(join(app.getPath('home'), 'EveryBuddy'))
    const isDefault = (path: unknown): boolean =>
      typeof path === 'string' && path.trim() !== '' && resolve(path.trim()) === legacyDefault
    const root = isDefault(parsed.root) ? '' : String(parsed.root || '').trim()
    const history = Array.isArray(parsed.history)
      ? parsed.history.filter((path) => typeof path === 'string' && path.trim() && !isDefault(path))
      : []
    const names =
      parsed.names && typeof parsed.names === 'object'
        ? Object.fromEntries(
            Object.entries(parsed.names as Record<string, unknown>).filter(
              ([path]) => !isDefault(path)
            )
          )
        : {}
    writeFileSync(to, JSON.stringify({ root, history, names }), 'utf8')
  } catch {
    // 记录损坏或格式不对：不搬，让开发版从默认目录重新开始。
  }
}
