import { app, shell, BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import macDockIcon from '../../resources/icon-mac.png?asset'
import { registerLoop } from './loop'
import { closeAllMcp } from './loop/mcp/manager'
import { registerEditorProtocol, registerEditorScheme } from './loop/editorProtocol'
import { registerPackageUiProtocol, registerPackageUiScheme } from './loop/local/uiProtocol'
import { registerScheduleLegacy } from './schedule'
import { registerTerminal } from './terminal'
import { registerSsh } from './ssh'
import { registerBrowser } from './browser'
import { guardAppShellNavigation } from './browser/shellGuard'
import { configureBrowserCdp } from './browser/cdp'
import { detailPanelWindow, registerDetailWindow } from './detailWindow'
import { registerProcessManager } from './processManager'
import { registerEditContextMenu } from './editContextMenu'
import { registerUpdater } from './updater'
import { registerTray, isQuitting, markQuitting } from './tray'
import { appUserModelId, prepareAppPaths } from './channel'

// 通道身份要在读 userData 和申请单实例锁之前定下来：
// 开发版与正式版用不同的 app 名和 userData 目录，单实例锁因此互不干扰。
prepareAppPaths()

// 编辑器预览走 ecfile://、安装包配置界面走 ecpkg://，都必须在 ready 之前声明特权。
registerEditorScheme()
registerPackageUiScheme()

// 基准按 1920×1080 设计：默认与最小窗口都是 1280×820，其余屏幕按工作区等比缩放。
const BASE_SCREEN = { width: 1920, height: 1080 }
const BASE_WINDOW = { width: 1280, height: 820 }

// 关闭主窗口时收进托盘是否可用。托盘没建起来时为 false，关闭按钮保持旧的退出行为。
let trayEnabled = false

function windowScale(): number {
  // getPrimaryDisplay().workArea 已排除任务栏/程序坞，比整屏尺寸更接近可用空间。
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  return Math.min(width / BASE_SCREEN.width, height / BASE_SCREEN.height)
}

// 主窗口只有一张。托盘、第二实例、程序坞激活都按这个引用唤回它，
// 不能拿 getAllWindows()[0]——独立详情窗口可能排在前面。
let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  const scale = windowScale()
  // Create the browser window.
  mainWindow = new BrowserWindow({
    width: Math.round(BASE_WINDOW.width * scale),
    height: Math.round(BASE_WINDOW.height * scale),
    minWidth: Math.round(BASE_WINDOW.width * scale),
    minHeight: Math.round(BASE_WINDOW.height * scale),
    show: false,
    autoHideMenuBar: true,
    title: 'Every Buddy',
    backgroundColor: '#0d1117',
    // 系统标题栏不跟随页面主题。macOS 收进内容区后，顶栏背景由页面自己铺。
    icon,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 18 } }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      // 渲染进程直连 chengzi-agent-server。服务端没有 CORS，桌面窗口需要放行跨域。
      webSecurity: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })

  const win = mainWindow

  // 点关闭按钮收进托盘：拦下这次关闭，把窗口藏起来，进程继续跑。
  // 托盘不可用、或退出流程已经开始时放行，保证用户总能真正关掉应用。
  win.on('close', (event) => {
    if (!trayEnabled || isQuitting() || win.isDestroyed()) return
    event.preventDefault()
    win.hide()
    // 独立详情窗口挂在主窗口上，主窗口藏了它也得跟着藏，否则会剩一张孤零零的面板。
    const popup = detailPanelWindow()
    if (popup) popup.hide()
  })

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  registerDetailWindow(mainWindow)

  // AI 通过 agent-browser / CDP 打开网页时，第一个 page target 就是这张窗口：
  // 不拦会被整个导航走，聊天界面直接消失。拦下来改在详情面板里开。
  guardAppShellNavigation(mainWindow.webContents)

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function revealMainWindow(): void {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (!win) {
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  // 主窗口是从托盘唤回的，详情面板跟着一起回来。
  const popup = detailPanelWindow()
  if (popup && !popup.isVisible()) {
    popup.show()
    popup.focus()
  }
}

// 同一台电脑只保留一个进程。后启动的实例退出，并唤起已经打开的窗口。
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (app.isReady()) revealMainWindow()
  })

  // 应用内浏览器对外开 CDP，agent-browser 才能驱动用户当前看着的页面。
  // 必须在 ready 之前加开关；端口 0 由系统分配，实际端口写到 DevToolsActivePort。
  // 放在单实例锁之后：后启动的实例直接退出，不能顺手删掉运行中实例的端口文件。
  configureBrowserCdp()

  app.whenReady().then(() => {
    electronApp.setAppUserModelId(appUserModelId())
    // 程序坞按整张图画布铺满。mac 图标内容只占 824/1024，四周留透明边，否则会比系统图标大一圈。
    if (process.platform === 'darwin') app.dock?.setIcon(macDockIcon)

    // Default open or close DevTools by F12 in development
    // and ignore CommandOrControl + R in production.
    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    registerEditContextMenu()
    ipcMain.on('ping', () => console.log('pong'))
    ipcMain.on('theme:background', (event, color: unknown) => {
      if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) return
      BrowserWindow.fromWebContents(event.sender)?.setBackgroundColor(color)
    })
    registerLoop()
    registerScheduleLegacy()
    registerTerminal()
    registerSsh()
    registerBrowser()
    registerProcessManager()
    // pdfjs 的中文 CMap 与标准字体随包分发：开发期在 node_modules，打包后在 resources/pdfjs。
    const pdfAssetRoot = app.isPackaged
      ? join(process.resourcesPath, 'pdfjs')
      : join(app.getAppPath(), 'node_modules/pdfjs-dist')
    registerEditorProtocol({
      cmaps: join(pdfAssetRoot, 'cmaps'),
      fonts: join(pdfAssetRoot, 'standard_fonts')
    })
    registerPackageUiProtocol()
    registerUpdater()

    // 托盘要先于主窗口建好：close 拦截按 trayEnabled 判断。
    trayEnabled = registerTray({
      show: revealMainWindow,
      quit: () => {
        markQuitting()
        app.quit()
      },
      iconPath: icon
    })

    createWindow()

    app.on('activate', () => {
      // macOS 关闭窗口后应用仍在。点 Dock 时没有窗口就再开一个，有窗口就唤到前面。
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
        return
      }
      revealMainWindow()
    })
  })

  // 非 macOS 在窗口全关时退出。macOS 需用户用 Cmd + Q 退出。
  // 有托盘时主窗口关闭只是藏起来、不会触发这个事件；这里只管托盘不可用的兜底。
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  // 无论从哪里发起退出（菜单、Cmd + Q、托盘、更新装包），都先立起退出标记，
  // 让主窗口的 close 拦截放行，否则会卡在 hide() 里退不出去。
  app.on('before-quit', () => {
    markQuitting()
    // 退出前关掉 MCP stdio 子进程，避免残留孤儿进程。
    void closeAllMcp()
  })
}
