import { app } from 'electron'
import { spawn } from 'child_process'
import { readFileSync, unlinkSync } from 'fs'
import { join } from 'path'
import { agentBrowserBin, exposeAgentBrowserBin } from './bin'

/**
 * 应用内浏览器的 CDP 出口。
 *
 * agent-browser（以及任何 CDP 客户端）要驱动「用户正在看的那个网页」，就得连到
 * 应用自己这个 Chromium。Electron 只提供进程级开关：打开 remote-debugging-port
 * 后，本窗口所有 webContents（主界面、浏览器标签、终端镜像）都会出现在 /json/list
 * 里，主进程再用 Target.getTargetInfo 把每个标签的 targetId 对出来，写进
 * <数据根>/browser-cdp.json，工具侧按 targetId 精确切到「当前页」。
 *
 * 端口用 0（系统分配）而不是写死：写死会跟本机其他 Electron/Chrome 撞端口，而且
 * 端口随应用实例变化，外部工具按状态文件里的值连就行。只监听回环地址。
 *
 * 安全边界：CDP 一旦打开，本机任意进程都能连上来读页面、执行脚本，和登录态同权。
 * 需要关掉时设 EVERYCODE_DISABLE_BROWSER_CDP=1；要固定端口（调试用）设
 * EVERYCODE_BROWSER_CDP_PORT=9333。
 */

export const CDP_PORT_ENV = 'EVERYCODE_BROWSER_CDP_PORT'
export const CDP_DISABLE_ENV = 'EVERYCODE_DISABLE_BROWSER_CDP'
/** agent-browser 自己认的环境变量：设置后所有命令默认连这个 CDP，而不是另起 Chrome。 */
export const AGENT_BROWSER_CDP_ENV = 'AGENT_BROWSER_CDP'
/** agent-browser 的会话名：同一次应用运行里所有命令共用，标签绑定才连续。 */
export const AGENT_BROWSER_SESSION_ENV = 'AGENT_BROWSER_SESSION'
/** 把会话钉在绑定标签上，绑定失效时失败而不是回落到应用主界面。 */
export const AGENT_BROWSER_PIN_TAB_ENV = 'AGENT_BROWSER_PIN_TAB'
export const AGENT_BROWSER_SESSION = 'everycode-browser'

const PORT_WAIT_MS = 5000
const PORT_POLL_MS = 100

let port = 0

function disabled(): boolean {
  const raw = (process.env[CDP_DISABLE_ENV] || '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

function wantedPort(): string {
  const raw = (process.env[CDP_PORT_ENV] || '').trim()
  return /^\d+$/.test(raw) ? raw : '0'
}

function portFile(): string {
  return join(app.getPath('userData'), 'DevToolsActivePort')
}

/** 必须在 app ready 之前调用：开关只能在这时加。 */
export function configureBrowserCdp(): void {
  if (disabled()) return
  if (!app.commandLine.hasSwitch('remote-debugging-port')) {
    app.commandLine.appendSwitch('remote-debugging-port', wantedPort())
  }
  // 上一次运行留下的端口文件可能还在，先删掉，等本次 Chromium 重新写。
  try {
    unlinkSync(portFile())
  } catch {
    // 本来就没有
  }
}

function readPortFile(): number {
  try {
    const text = readFileSync(portFile(), 'utf8')
    const first = text.split(/\r?\n/)[0]?.trim() || ''
    const parsed = Number(first)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return 0
  }
}

/** app ready 之后调用：等 Chromium 写好端口，并把 agent-browser 的环境变量铺好。 */
export async function startBrowserCdp(): Promise<number> {
  // 先把内置 agent-browser 的目录登记到进程环境：即使 CDP 关掉，AI 侧执行
  // `agent-browser ...` 也应该命中安装包自带的那份。
  exposeAgentBrowserBin()
  if (disabled()) return 0
  const manual = (process.env[CDP_PORT_ENV] || '').trim()
  const deadline = Date.now() + PORT_WAIT_MS
  // 固定端口时 Chromium 不一定写 DevToolsActivePort，直接信任配置。
  if (/^\d+$/.test(manual) && Number(manual) > 0) {
    port = Number(manual)
  } else {
    while (!port && Date.now() < deadline) {
      port = readPortFile()
      if (!port) await new Promise((resolve) => setTimeout(resolve, PORT_POLL_MS))
    }
  }
  if (!port) return 0
  process.env[AGENT_BROWSER_CDP_ENV] = String(port)
  process.env[CDP_PORT_ENV] = String(port)
  // 显式 --session 仍然会覆盖它；这里只定默认会话，避免每条命令各开一份。
  if (!process.env[AGENT_BROWSER_SESSION_ENV]) {
    process.env[AGENT_BROWSER_SESSION_ENV] = AGENT_BROWSER_SESSION
  }
  // 会话钉在绑定的标签上：目标页被关掉时宁可报错，也不要回落到应用主界面。
  process.env[AGENT_BROWSER_PIN_TAB_ENV] = '1'
  return port
}

/** 当前实例的 CDP 端口；没开或还没就绪时是 0。 */
export function browserCdpPort(): number {
  return port
}

/**
 * 把 agent-browser 的共享会话绑定到某个浏览器标签。
 *
 * 只靠 CDP 的「active target」不够：agent-browser 默认会挑当前聚焦的页面，而用户
 * 在聊天框里打字时聚焦的是应用主界面，AI 一执行就会把主界面导航走。绑定的会话
 * 会持久化到 ~/.agent-browser，之后新起的 agent-browser MCP 直接操作这个标签。
 * 绑定失败不影响浏览器本身，命令走不到时 AI 会收到错误而不是误改主界面。
 */
export function bindAgentBrowserTab(targetId: string): void {
  if (!port || !targetId || disabled()) return
  const bin = agentBrowserBin()
  try {
    const child = spawn(
      bin,
      ['--cdp', String(port), '--session', AGENT_BROWSER_SESSION, 'tab', targetId],
      {
        stdio: 'ignore',
        windowsHide: true
      }
    )
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // agent-browser 没装 / 启动失败：AI 侧会自己报连接错误
  }
}
