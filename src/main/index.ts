import { app, shell, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import macDockIcon from '../../resources/icon-mac.png?asset'
import { registerLoop } from './loop'
import { closeAllMcp } from './loop/mcp/manager'
import { registerEditorProtocol, registerEditorScheme } from './loop/editorProtocol'
import { registerScheduleLegacy } from './schedule'
import { registerTodo } from './todo'
import { registerTerminal } from './terminal'
import { registerProcessManager } from './processManager'
import { registerUiProtocol, registerUiScheme } from './loop/package/uiProtocol'
import { registerUpdater } from './updater'
import { appUserModelId, prepareAppPaths } from './channel'
import { readWindowState, trackWindowState } from './windowState'

// 通道身份要在读 userData 和申请单实例锁之前定下来：
// 开发版与正式版用不同的 app 名和 userData 目录，单实例锁因此互不干扰。
prepareAppPaths()

// 插件配置界面走自定义协议，特权声明必须在 app ready 之前完成。
registerUiScheme()
// 编辑器预览走 ecfile://，同样要在 ready 之前声明特权。
registerEditorScheme()

function createWindow(): void {
  const state = readWindowState()
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    ...(state.bounds ?? {}),
    width: state.bounds?.width ?? 1440,
    height: state.bounds?.height ?? 900,
    minWidth: 1080,
    minHeight: 560,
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

  // 主进程改动不会热重启（`npm run dev` 不带 --watch），重启都是用户主动做的，
  // 所以窗口照常显示；位置沿用上一次。
  trackWindowState(mainWindow)

  mainWindow.on('ready-to-show', () => {
    if (state.maximized) mainWindow.maximize()
    mainWindow.show()
    mainWindow.focus()
  })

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
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) {
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

// 同一台电脑只保留一个进程。后启动的实例退出，并唤起已经打开的窗口。
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (app.isReady()) revealMainWindow()
  })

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

    ipcMain.on('ping', () => console.log('pong'))
    ipcMain.on('theme:background', (event, color: unknown) => {
      if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) return
      BrowserWindow.fromWebContents(event.sender)?.setBackgroundColor(color)
    })
    registerLoop()
    registerScheduleLegacy()
    registerTodo()
    registerTerminal()
    registerProcessManager()
    registerUiProtocol()
    // pdfjs 的中文 CMap 与标准字体随包分发：开发期在 node_modules，打包后在 resources/pdfjs。
    const pdfAssetRoot = app.isPackaged
      ? join(process.resourcesPath, 'pdfjs')
      : join(app.getAppPath(), 'node_modules/pdfjs-dist')
    registerEditorProtocol({
      cmaps: join(pdfAssetRoot, 'cmaps'),
      fonts: join(pdfAssetRoot, 'standard_fonts')
    })
    registerUpdater()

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
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  // 退出前关掉 MCP stdio 子进程，避免残留孤儿进程。
  app.on('before-quit', () => {
    void closeAllMcp()
  })
}
