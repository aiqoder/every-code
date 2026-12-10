/**
 * 应用窗口导航闸门的回归。
 *
 * AI 用 agent-browser 打开网页时，CDP 的第一个 page target 就是应用主窗口；
 * 拦住它、改在详情面板打开，是「通过 AI 对话打开网页」能落到面板上的关键。
 * 这里只测纯判断逻辑，不启动 Electron。
 *
 * 运行：node tests/browser-shell-guard.test.mjs
 */
import { withMainModules } from './support/load-main.mjs'

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) passed += 1
  else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  — ${detail}` : ''}`)
}

const DEV = 'http://localhost:5173'

await withMainModules({ shell: '/src/main/browser/appShell.ts' }, async ({ shell }) => {
  check('开发态地址算应用界面', shell.isAppShellUrl(`${DEV}/#/chat?workspaceId=1`, DEV))
  check('打包后的 file:// 算应用界面', shell.isAppShellUrl('file:///app/renderer/index.html', DEV))
  check('about:blank 算应用界面', shell.isAppShellUrl('about:blank', DEV))
  check('编辑器预览协议算应用界面', shell.isAppShellUrl('ecfile:///tmp/a.md', DEV))
  check('外部站点不算应用界面', !shell.isAppShellUrl('https://www.bing.com', DEV))
  check('本机另一个服务不算应用界面', !shell.isAppShellUrl('http://127.0.0.1:8182/#/login', DEV))
  check(
    '同主机不同端口也不算',
    !shell.isAppShellUrl('http://localhost:8082/#/login', DEV),
    'localhost:8082'
  )

  const external = shell.decideAppShellNavigation('http://localhost:8082/#/login', DEV)
  check('外部网页要拦', external.intercept === true)
  check('拦下后给出规范化地址', external.url === 'http://localhost:8082/#/login', external.url)

  const externalDoc = shell.decideAppShellNavigation('https://example.com/docs', DEV)
  check(
    '外部站点要拦并规范化',
    externalDoc.intercept && externalDoc.url === 'https://example.com/docs',
    externalDoc.url
  )

  check(
    '应用自己的路由不拦',
    shell.decideAppShellNavigation(`${DEV}/#/detail-popout?dir=/tmp`, DEV).intercept === false
  )
  check(
    'javascript: 不在这里拦',
    shell.decideAppShellNavigation('javascript:alert(1)', DEV).intercept === false
  )
  check(
    '大小写混写的 http 也拦',
    shell.decideAppShellNavigation('HTTP://EXAMPLE.COM/a', DEV).intercept === true
  )

  check('无协议规范化为 https', shell.normalizeBrowserUrl('example.com') === 'https://example.com/')
  check('非 http(s) 不规范化', shell.normalizeBrowserUrl('ftp://example.com') === null)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
