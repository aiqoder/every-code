import { app } from 'electron'
import { accessSync, chmodSync, constants, existsSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join } from 'path'

/**
 * agent-browser 可执行文件的定位。
 *
 * 安装包自带一份（构建时 scripts/prepare-agent-browser.mjs 按平台裁好，
 * electron-builder 用 extraResources 放到 resources/agent-browser/）。用户机器上
 * 没装 agent-browser、或装的是别的版本，都不影响应用里的行为。
 *
 * 优先级：
 *   1. AGENT_BROWSER_BIN —— 调试/自备版本时手动覆盖
 *   2. 安装包内置       —— 正式使用时走这条，版本随应用发布
 *   3. 开发态 node_modules —— 开发时和安装包跑同一个版本
 *   4. 系统全局         —— 老版本升级上来的兜底（内置缺失时不让功能整体不可用）
 */

const BIN_NAME = process.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser'

/** 当前平台对应的二进制后缀，例如 darwin-arm64、linux-x64。 */
function platformKey(): string {
  const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : ''
  if (!arch) return ''
  if (process.platform === 'darwin') return `darwin-${arch}`
  if (process.platform === 'win32') return `win32-${arch}`
  if (process.platform === 'linux') return `linux-${arch}`
  return ''
}

/** 存在且可执行才返回路径；npm 镜像解包丢了执行位时补一次 0755。 */
function executablePath(path: string): string {
  if (!existsSync(path)) return ''
  if (process.platform === 'win32') return path
  try {
    accessSync(path, constants.X_OK)
  } catch {
    try {
      chmodSync(path, 0o755)
    } catch {
      return ''
    }
  }
  return path
}

/** 安装包内置的那份：<resources>/agent-browser/agent-browser[.exe]。 */
function packagedBin(): string {
  if (!app.isPackaged) return ''
  return executablePath(join(process.resourcesPath, 'agent-browser', BIN_NAME))
}

/** 开发态用 node_modules 里的同一版本，避免开发机和安装包行为不一致。 */
function devBin(): string {
  if (app.isPackaged) return ''
  const key = platformKey()
  if (!key) return ''
  const ext = process.platform === 'win32' ? '.exe' : ''
  return executablePath(
    join(app.getAppPath(), 'node_modules', 'agent-browser', 'bin', `agent-browser-${key}${ext}`)
  )
}

/** 系统全局安装的位置：GUI 进程的 PATH 里通常没有 Homebrew / npm 全局目录。 */
function globalBin(): string {
  const candidates: string[] = []
  if (process.platform === 'darwin' || process.platform === 'linux') {
    candidates.push(
      '/opt/homebrew/bin/agent-browser',
      '/usr/local/bin/agent-browser',
      join(homedir(), '.local', 'bin', 'agent-browser'),
      join(homedir(), '.npm-global', 'bin', 'agent-browser')
    )
  }
  return candidates.find((path) => existsSync(path)) || ''
}

/** agent-browser 可执行文件路径；都没有时返回命令名，交给 PATH 查找并让报错原样暴露。 */
export function agentBrowserBin(): string {
  const explicit = (process.env.AGENT_BROWSER_BIN || '').trim()
  if (explicit) return explicit
  return packagedBin() || devBin() || globalBin() || 'agent-browser'
}

/**
 * 内置二进制所在目录。把它放到 PATH 前面，AI 的 shell（以及 MCP stdio 连接器）
 * 里直接写 `agent-browser ...` 就会命中内置版本，而不是用户自己装的那个。
 */
export function agentBrowserBinDir(): string {
  const bin = agentBrowserBin()
  if (!bin || !isAbsolute(bin)) return ''
  return dirname(bin)
}

/** 目录写给子进程看的那个环境变量；systemPath() 会把它排到 PATH 最前面。 */
export const AGENT_BROWSER_BIN_DIR_ENV = 'EVERYCODE_AGENT_BROWSER_BIN_DIR'

/**
 * 启动时调一次：把内置目录登记到进程环境。
 *
 * 不直接让 mcp/env.ts import 本模块，是因为 env.ts 还会被 node 单测直接加载，
 * 那里没有 electron runtime；用环境变量传一层，模块依赖保持单向。
 */
export function exposeAgentBrowserBin(): string {
  const dir = agentBrowserBinDir()
  if (dir) process.env[AGENT_BROWSER_BIN_DIR_ENV] = dir
  return dir
}

/**
 * 服务端下发的 MCP 连接器可能把 command 写成 `agent-browser`、某个全局绝对路径，
 * 或者 `npx agent-browser`。这里统一换成本机实际要用的那份，保证连接器和 shell
 * 走同一个二进制，也不会因为用户机器没装而下载别的版本。
 */
export function resolveAgentBrowserInvocation(
  command: string,
  args: string[]
): { command: string; args: string[] } {
  const name = command.trim().replace(/\\/g, '/').split('/').pop() || ''
  if (/^agent-browser(\.exe)?$/i.test(name)) {
    return { command: agentBrowserBin(), args }
  }
  // npx / bunx 形式：去掉包名（和 npx 自己的开关），保留真正的子命令与参数
  if (/^(npx|bunx)$/i.test(name)) {
    const index = args.findIndex((arg) => /^agent-browser(@[\w.-]+)?$/i.test(arg))
    if (index >= 0) {
      return { command: agentBrowserBin(), args: args.slice(index + 1) }
    }
  }
  return { command, args }
}
