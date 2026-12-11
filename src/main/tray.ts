import { app, Menu, Tray, nativeImage, type NativeImage } from 'electron'

/**
 * 关闭主窗口时收进系统托盘，而不是退出。
 *
 * 托盘是「窗口关了但进程还活着」时唯一能唤回界面的入口，所以：
 * - 托盘建不出来的环境（部分 Linux 桌面没有 AppIndicator）返回 false，
 *   关闭按钮保持旧行为，避免出现关掉窗口后既没界面也没托盘的死进程；
 * - 真正退出时（before-quit 之后）不再拦截关闭，见 isQuitting / markQuitting。
 */

export interface TrayOptions {
  /** 把主窗口唤回前台；窗口已经销毁时由调用方重建。 */
  show: () => void
  /** 真正退出应用。 */
  quit: () => void
  /** 托盘图标文件，由调用方按打包前后路径给出。 */
  iconPath: string
  /** 图标文件已经被加载成 NativeImage 时直接传它，省一次磁盘读取。 */
  icon?: NativeImage
}

let tray: Tray | null = null
let quitting = false

/** 退出流程已经开始：此时关闭窗口要真的关，不能再收进托盘。 */
export function isQuitting(): boolean {
  return quitting
}

export function markQuitting(): void {
  quitting = true
}

export function hasTray(): boolean {
  return tray !== null && !tray.isDestroyed()
}

/** 测试用：清掉托盘实例，让下一次 registerTray 重新创建。 */
export function resetTrayForTest(): void {
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
}

/**
 * 托盘用应用图标缩出来的彩色小图（16 × 16，另补一张 2x）。
 * 不用 macOS 的 template image：模板图只取 alpha 通道，整块圆角底板会变成一个黑方块。
 */
export function trayImage(source: NativeImage): NativeImage {
  if (source.isEmpty()) return source
  const base = source.resize({ width: 16, height: 16, quality: 'best' })
  base.addRepresentation({
    scaleFactor: 2,
    buffer: source.resize({ width: 32, height: 32, quality: 'best' }).toPNG()
  })
  return base
}

export function registerTray(options: TrayOptions): boolean {
  if (hasTray()) return true
  try {
    const source = options.icon ?? nativeImage.createFromPath(options.iconPath)
    const image = trayImage(source)
    if (image.isEmpty()) return false
    const instance = new Tray(image)
    tray = instance
    instance.setToolTip(app.getName())
    instance.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => options.show() },
        { type: 'separator' },
        { label: `退出 ${app.getName()}`, click: () => options.quit() }
      ])
    )
    // macOS 设了 context menu 后单击直接弹菜单，不再需要 click 事件。
    if (process.platform !== 'darwin') {
      instance.on('click', () => options.show())
      instance.on('double-click', () => options.show())
    }
    return true
  } catch {
    tray = null
    return false
  }
}
