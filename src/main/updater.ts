import { execFile } from 'child_process'
import { app, BrowserWindow, ipcMain, net } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { AppAdapter } from 'electron-updater/out/AppAdapter'
import type { ProgressInfo, UpdateDownloadedEvent, UpdateInfo } from 'electron-updater'
import type { UpdateCheckResult, UpdateInstallResult, UpdateStatus } from '../shared/updater'
import { isAutoUpdateWindow, msUntilNextWindow, orderFeedsByLatency } from '../shared/updatePolicy'
import { updatesDir } from './loop/paths'
import {
  cleanStaleUpdateExtracts,
  installDownloadedMacApp,
  macInstallInProgress,
  rememberDownloadedUpdate,
  revealManualInstall,
  type MacManualInstallInfo
} from './macUpdate'

const GITHUB_DOWNLOAD_ROOT = 'https://github.com/aiqoder/every-code/releases/latest/download'

/**
 * 拼在 GitHub 下载地址前面的镜像前缀。
 * 每次检查会并行探测所有线路并测量延迟，按快慢排序后依次尝试，
 * 所以这里的顺序只影响同延迟时的兜底优先级，不决定实际使用哪条。
 */
const DOWNLOAD_ACCELERATORS = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://gh-proxy.org/',
  'https://gh-proxy.net/',
  'https://gh.nxnow.top/'
]

const PROBE_TIMEOUT_MS = 8000
/** 拿到第一条可用线路后再等一小段，让响应稍慢但更快的线路有机会排进来。 */
const FEED_GRACE_MS = 1800
/** 启动后到首次自动检查的延迟，避免和窗口初始化抢资源。 */
const STARTUP_CHECK_DELAY_MS = 4000
/** 窗口内检查/下载失败后，隔一小时再试。 */
const SILENT_RETRY_MS = 60 * 60 * 1000

let quietErrors = false
let feedQueue: string[] = []
let checkTask: Promise<boolean> | null = null
let downloadTask: Promise<void> | null = null
let updateAvailable = false
let downloadedVersion = ''
/** 用户这次主动点了「检查更新」；即使复用的是后台静默任务，错误也要显示。 */
let manualCheckRequested = false
/** macOS 当前安装包是否为无证书的 ad-hoc 签名，用于界面提示。 */
let macAdhocSignature = false
/** macOS 手动安装材料，供「在访达中显示」重新打开。 */
let manualInstallInfo: MacManualInstallInfo | null = null

function broadcast(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue
    win.webContents.send('updater:status', status)
  }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return '检查更新失败'
}

function formatReleaseNotes(notes: UpdateInfo['releaseNotes']): string {
  if (typeof notes === 'string') return notes.trim()
  if (!Array.isArray(notes)) return ''
  return notes
    .map((item) => (item.note ?? '').trim())
    .filter((note) => note.length > 0)
    .join('\n\n')
}

function channelFileName(): string {
  if (process.platform === 'darwin') return 'latest-mac.yml'
  if (process.platform === 'linux') {
    const suffix = process.arch === 'x64' ? '' : `-${process.arch}`
    return `latest-linux${suffix}.yml`
  }
  return 'latest.yml'
}

function updateFeeds(): string[] {
  return [
    GITHUB_DOWNLOAD_ROOT,
    ...DOWNLOAD_ACCELERATORS.map((prefix) => `${prefix}${GITHUB_DOWNLOAD_ROOT}`)
  ]
}

function isUpdateManifest(body: string): boolean {
  return body.length < 65536 && /^version:\s*\d+\.\d+\.\d+/m.test(body) && body.includes('sha512:')
}

/** 探测一条线路是否可用，同时返回总耗时（含完整读取 manifest）。 */
async function probeFeed(feed: string): Promise<number | null> {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const response = await net.fetch(`${feed}/${channelFileName()}`, {
      signal: controller.signal,
      redirect: 'follow'
    })
    if (!response.ok) return null
    const ok = isUpdateManifest(await response.text())
    return ok ? Date.now() - startedAt : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 并行探测所有线路，返回按实测延迟升序排列的可用线路。
 * 直连 github.com 在国内经常超时，而各镜像的可用性/速度每秒都在变，
 * 所以不做固定优先级，每次检查都重新测一遍。
 */
function rankFeeds(): Promise<string[]> {
  const feeds = updateFeeds()
  return new Promise((resolve) => {
    const latency = new Map<string, number>()
    let pending = feeds.length
    let settled = false
    let grace: ReturnType<typeof setTimeout> | undefined
    const finish = (): void => {
      if (settled) return
      settled = true
      if (grace) clearTimeout(grace)
      resolve(orderFeedsByLatency(feeds, latency))
    }
    for (const feed of feeds) {
      void probeFeed(feed).then((ms) => {
        if (settled) return
        if (ms != null) {
          latency.set(feed, ms)
          // 第一条可用线路出现后给其它线路一个宽限期，让它按真实延迟重新排序。
          if (!grace) grace = setTimeout(finish, FEED_GRACE_MS)
        }
        pending -= 1
        if (pending === 0) finish()
      })
    }
  })
}

/**
 * silent 用于后台静默流程：连不上服务器不该在用户开机时弹「更新失败」，
 * 只把错误抛出交给调用方吞掉；用户主动检查时才广播给界面。
 */
function failUpdate(error: unknown, fallback: string, silent = false): never {
  const message = toErrorMessage(error) || fallback
  // 静默任务被用户主动检查复用（checkTask 去重）时，也要把错误报出来。
  if (!silent || manualCheckRequested) broadcast({ state: 'error', message })
  if (error instanceof Error && error.message.trim()) throw error
  throw new Error(message)
}

/** 选一个能连上的源完成一次检查；返回是否有可用更新。 */
async function runCheck(silent = false): Promise<boolean> {
  const feeds = await rankFeeds()
  if (feeds.length === 0) {
    failUpdate(new Error('暂时连不上更新服务器'), '暂时连不上更新服务器', silent)
  }
  let lastError: unknown
  quietErrors = true
  try {
    for (let index = 0; index < feeds.length; index += 1) {
      try {
        autoUpdater.setFeedURL(feeds[index])
        const result = await autoUpdater.checkForUpdates()
        if (result == null || !result.isUpdateAvailable) {
          feedQueue = []
          updateAvailable = false
          return false
        }
        feedQueue = feeds.slice(index)
        updateAvailable = true
        return true
      } catch (error) {
        lastError = error
      }
    }
  } finally {
    quietErrors = false
  }
  feedQueue = []
  updateAvailable = false
  failUpdate(lastError, '检查更新失败', silent)
}

function checkWithMirrors(silent = false): Promise<boolean> {
  if (checkTask) return checkTask
  checkTask = runCheck(silent).finally(() => {
    checkTask = null
  })
  return checkTask
}

function downloadWithMirrors(silent = false): Promise<void> {
  if (downloadTask) return downloadTask
  downloadTask = runDownload(silent).finally(() => {
    downloadTask = null
  })
  return downloadTask
}

async function runDownload(silent = false): Promise<void> {
  if (feedQueue.length === 0) await checkWithMirrors(silent)
  if (feedQueue.length === 0 || !updateAvailable) {
    throw new Error('当前没有可下载的更新')
  }
  let lastError: unknown
  quietErrors = true
  try {
    for (let index = 0; index < feedQueue.length; index += 1) {
      try {
        if (index > 0) {
          autoUpdater.setFeedURL(feedQueue[index])
          const result = await autoUpdater.checkForUpdates()
          if (result == null || !result.isUpdateAvailable) {
            throw new Error('暂时连不上更新服务器')
          }
        }
        await autoUpdater.downloadUpdate()
        return
      } catch (error) {
        lastError = error
      }
    }
  } finally {
    quietErrors = false
  }
  failUpdate(lastError, '下载更新失败', silent)
}

/**
 * 把 electron-updater 的下载目录从系统缓存改到 <本机数据根>/updates。
 * 用户在「先静默下载、再提醒」的流程里，更新包算应用的一部分：
 * 清理系统缓存不该把它一起清掉，应用重启后也应该能续上。
 */
function redirectUpdateCache(): void {
  // app 是 protected 字段，但下载目录只在首次下载时懒加载，这里换掉即可生效。
  const target = (autoUpdater as unknown as { app: AppAdapter }).app
  const adapter: AppAdapter = {
    get version() {
      return target.version
    },
    get name() {
      return target.name
    },
    get isPackaged() {
      return target.isPackaged
    },
    get appUpdateConfigPath() {
      return target.appUpdateConfigPath
    },
    get userDataPath() {
      return target.userDataPath
    },
    get baseCachePath() {
      return updatesDir()
    },
    whenReady: () => target.whenReady(),
    relaunch: () => target.relaunch(),
    quit: () => target.quit(),
    onQuit: (handler) => target.onQuit(handler)
  }
  ;(autoUpdater as unknown as { app: AppAdapter }).app = adapter
}

/** 当前应用是不是 ad-hoc 签名（没有 Apple 开发者证书）。 */
function detectMacAdhocSignature(): void {
  if (process.platform !== 'darwin' || !app.isPackaged) return
  execFile(
    '/usr/bin/codesign',
    ['-dv', app.getPath('exe')],
    { timeout: 5000 },
    (_error, _stdout, stderr) => {
      macAdhocSignature = /Signature=adhoc/i.test(stderr)
    }
  )
}

function downloadedStatus(event: UpdateDownloadedEvent): UpdateStatus {
  downloadedVersion = event.version
  return {
    state: 'downloaded',
    version: event.version,
    macUnsigned: process.platform === 'darwin' && macAdhocSignature
  }
}

function installManually(info: MacManualInstallInfo, reason: string): UpdateStatus {
  return {
    state: 'manual-install',
    version: info.version,
    stagedApp: info.stagedApp,
    installer: info.installer,
    readme: info.readme,
    reason
  }
}

function configurePackagedUpdater(): void {
  autoUpdater.autoDownload = false
  // 「下载完再提醒用户」：退出时不自动装，必须由用户在界面里确认。
  autoUpdater.autoInstallOnAppQuit = false

  autoUpdater.on('checking-for-update', () => {
    broadcast({ state: 'checking' })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    updateAvailable = true
    broadcast({
      state: 'available',
      version: info.version,
      releaseNotes: formatReleaseNotes(info.releaseNotes)
    })
  })

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    updateAvailable = false
    broadcast({ state: 'not-available', version: info.version })
  })

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    const percent = Number.isFinite(progress.percent) ? progress.percent : 0
    broadcast({ state: 'downloading', percent })
  })

  autoUpdater.on('update-downloaded', (event: UpdateDownloadedEvent) => {
    if (process.platform === 'darwin') {
      rememberDownloadedUpdate([event.downloadedFile], event.version)
    }
    broadcast(downloadedStatus(event))
  })

  autoUpdater.on('error', (error: Error, message?: string) => {
    if (quietErrors) return
    const text = error instanceof Error && error.message.trim() ? error.message : message
    broadcast({ state: 'error', message: text?.trim() || '更新失败' })
  })
}

/** 后台静默流程：检查，有更新就直接下载，下载完才发提醒。失败不打扰用户。 */
async function silentCheckAndDownload(): Promise<void> {
  const available = await checkWithMirrors(true)
  if (!available) return
  await downloadWithMirrors(true)
}

let silentTimer: ReturnType<typeof setTimeout> | null = null

function scheduleSilent(delayMs: number): void {
  if (silentTimer) clearTimeout(silentTimer)
  silentTimer = setTimeout(
    () => {
      silentTimer = null
      void runSilent()
    },
    Math.max(0, delayMs)
  )
  silentTimer.unref()
}

/**
 * 自动更新的调度入口。只在 8:00–20:00 启动自动检查与下载：
 * - 窗口外一律推迟到下一个 08:00，不替用户开机就下大包；
 * - 窗口内每小时检查一次，覆盖「白天才发布的版本」；
 * - 出错同样一小时后再试；
 * - 已下载、等待用户确认安装时不再检查，排到下一个窗口。
 * 已在窗口内启动的下载不会因为跨过 20:00 被中断。
 * 用户手动点「检查更新」不走这里，任何时间都可以。
 */
async function runSilent(): Promise<void> {
  if (downloadedVersion) {
    scheduleSilent(msUntilNextWindow(new Date()))
    return
  }
  if (!isAutoUpdateWindow(new Date())) {
    scheduleSilent(msUntilNextWindow(new Date()))
    return
  }
  try {
    await silentCheckAndDownload()
  } catch {
    // 窗口内失败：一小时后重试；如果这时已跨过 20:00，就顺延到明早。
  }
  if (!isAutoUpdateWindow(new Date())) {
    scheduleSilent(msUntilNextWindow(new Date()))
    return
  }
  scheduleSilent(SILENT_RETRY_MS)
}

async function installUpdate(): Promise<UpdateInstallResult> {
  if (!app.isPackaged) return { kind: 'none' }
  if (!downloadedVersion) return { kind: 'none' }
  if (process.platform === 'darwin') {
    if (macInstallInProgress()) return { kind: 'installing' }
    const manual = await installDownloadedMacApp({ adhoc: macAdhocSignature })
    if (manual) {
      manualInstallInfo = manual
      const reason = macAdhocSignature
        ? '应用没有使用 Apple 开发者证书签名，无法在应用内自动替换，需要用安装脚本完成更新'
        : '更新包没有通过 macOS 签名校验，可能已损坏，需要用安装脚本完成更新'
      broadcast(installManually(manual, reason))
      return { kind: 'manual', info: manual, reason }
    }
    return { kind: 'installing' }
  }
  autoUpdater.quitAndInstall(false, true)
  return { kind: 'installing' }
}

export function registerUpdater(): void {
  if (app.isPackaged) {
    redirectUpdateCache()
    detectMacAdhocSignature()
    configurePackagedUpdater()
  }

  ipcMain.handle('updater:version', () => app.getVersion())

  ipcMain.handle('updater:check', async (): Promise<UpdateCheckResult> => {
    const version = app.getVersion()
    if (!app.isPackaged) {
      broadcast({ state: 'not-available', version })
      return { packaged: false, version }
    }
    // 用户主动检查：失败要点出来，不能静默吞掉。
    manualCheckRequested = true
    try {
      const available = await checkWithMirrors()
      // 同样遵守「静默下载」：发现更新就后台下载，不弹是否下载的确认。
      if (available) {
        void downloadWithMirrors().catch(() => undefined)
      } else if (downloadedVersion) {
        broadcast({
          state: 'downloaded',
          version: downloadedVersion,
          macUnsigned: macAdhocSignature
        })
      }
    } finally {
      manualCheckRequested = false
    }
    return { packaged: true, version }
  })

  ipcMain.handle('updater:download', async (): Promise<boolean> => {
    if (!app.isPackaged) return false
    await downloadWithMirrors()
    return true
  })

  ipcMain.handle('updater:install', async (): Promise<UpdateInstallResult> => {
    return installUpdate()
  })

  /** macOS 手动安装：在访达里露出解包好的新 .app，并打开安装说明。 */
  ipcMain.handle('updater:reveal-manual', async (): Promise<boolean> => {
    if (process.platform !== 'darwin' || !manualInstallInfo) return false
    revealManualInstall(manualInstallInfo)
    return true
  })

  if (!app.isPackaged) return

  // 上一轮启动遗留的解包目录只在更新失败/放弃时产生，启动时清一下。
  void cleanStaleUpdateExtracts()

  // 自动更新只在 8:00–20:00 跑；窗口外加了 STARTUP_CHECK_DELAY_MS 仍是窗口外，
  // 直接排到下一个 08:00，避免开机就替用户下载大包。
  const delay = isAutoUpdateWindow(new Date())
    ? STARTUP_CHECK_DELAY_MS
    : msUntilNextWindow(new Date()) + STARTUP_CHECK_DELAY_MS
  scheduleSilent(delay)
}
