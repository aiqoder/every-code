/**
 * 在系统默认浏览器里打开外部链接。
 *
 * 渲染进程不自己起新窗口：主进程用 setWindowOpenHandler 把 window.open 拦下，
 * 交给 shell.openExternal，所以这里只要走 window.open 即可。
 * 只放行 http(s) 和 mailto，其它协议（file:、自定义 scheme）一律忽略，避免被终端里的
 * 恶意输出诱导执行本地路径或唤起别的应用。
 */
export function openExternalUrl(url: string): void {
  const trimmed = url.trim()
  if (!/^(https?:|mailto:)/i.test(trimmed)) return
  window.open(trimmed, '_blank', 'noopener')
}
