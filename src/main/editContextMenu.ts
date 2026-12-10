import { BrowserWindow, Menu, app, type MenuItemConstructorOptions } from 'electron'

/**
 * 文本框的右键菜单：剪切 / 复制 / 粘贴。
 *
 * Electron 默认不接管 context-menu，渲染层的 textarea 右键在 macOS 上没有任何反应。
 * 这里按点击位置的编辑状态动态生成：不可编辑或没选中时对应项置灰，而不是整条菜单消失——
 * 用户至少能看到功能在哪，不会以为「这个框不支持复制粘贴」。
 */
export function registerEditContextMenu(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('context-menu', (_event, params) => {
      // 只处理应用窗口；浏览器标签页（WebContentsView）保留网页自己的右键行为
      if (contents.getType() !== 'window') return
      const hasSelection = params.selectionText.trim().length > 0
      if (!params.isEditable && !hasSelection) return
      const flags = params.editFlags
      const template: MenuItemConstructorOptions[] = [
        {
          label: '剪切',
          role: 'cut',
          enabled: params.isEditable && (flags.canCut ?? hasSelection)
        },
        {
          label: '复制',
          role: 'copy',
          enabled: flags.canCopy ?? hasSelection
        },
        {
          label: '粘贴',
          role: 'paste',
          enabled: params.isEditable && (flags.canPaste ?? true)
        }
      ]
      Menu.buildFromTemplate(template).popup({
        window: BrowserWindow.fromWebContents(contents) ?? undefined
      })
    })
  })
}
