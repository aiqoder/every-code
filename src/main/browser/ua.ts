/**
 * 面板浏览器与 webfetch 共用的 UA。
 *
 * Electron / 自造 UA 里带 Electron、应用名或工具名，很多站点会据此当成非标准浏览器：
 * 降级静态页、不给扫码登录、甚至直接拦掉。这里统一报同平台的 Chrome，
 * 版本号取当前内核的 Chrome 主版本，避免写死一个很快过期的数字。
 */
export function chromeUserAgent(): string {
  const major = (process.versions.chrome || '120.0.0.0').split('.')[0] || '120'
  const version = `${major}.0.0.0`
  if (process.platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`
  }
  if (process.platform === 'win32') {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`
  }
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`
}
