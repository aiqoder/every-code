import { execFile } from 'child_process'
import { existsSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { basename, delimiter, join } from 'path'

/**
 * MCP stdio 子进程的 PATH。
 *
 * 图形界面启动的应用（双击 .app、Finder 打开）只继承系统级 PATH
 * （macOS 上通常是 /usr/bin:/bin:/usr/sbin:/sbin），nvm / fnm / Homebrew / Volta
 * 装的 npx、node、uvx 都不在里面，于是连接器一 spawn 就是 ENOENT。
 * 开发时从终端启动，PATH 完整，所以这个问题只在打包安装后暴露。
 *
 * 这里按「用户终端里看到的 PATH」补齐：先问登录 shell，再叠加常见安装目录，
 * 最后接上当前进程的 PATH。结果缓存一次，避免每次连接都起子进程。
 */

const MAX_SHELL_WAIT_MS = 6000

/** 只在这些目录里找 PATH，不执行任何用户输入的命令。 */
function loginShellPath(shell: string): Promise<string> {
  return new Promise((resolve) => {
    // fish 的 PATH 是列表，直接用 $PATH 会被空格拆开；用 string join 拼成冒号分隔。
    const isFish = basename(shell) === 'fish'
    const script = isFish ? 'string join : $PATH' : 'printf %s "$PATH"'
    // -i 让 .zshrc / .bashrc 里的 nvm、fnm 初始化跑起来；-l 保证拿到登录环境。
    execFile(
      shell,
      ['-ilc', script],
      { timeout: MAX_SHELL_WAIT_MS, maxBuffer: 64 * 1024, env: process.env },
      (err, stdout) => {
        if (err && !stdout) {
          resolve('')
          return
        }
        resolve(String(stdout || '').trim())
      }
    )
  })
}

/** nvm 把当前版本放在 ~/.nvm/versions/node/<版本>/bin，登录 shell 没初始化 nvm 时自己找一次。 */
function nvmBinDirs(): string[] {
  const root = join(homedir(), '.nvm', 'versions', 'node')
  try {
    const versions = readdirSync(root).sort((a, b) =>
      b.localeCompare(a, undefined, { numeric: true })
    )
    return versions.slice(0, 2).map((version) => join(root, version, 'bin'))
  } catch {
    return []
  }
}

/** 常见安装目录：登录 shell 没配好（或根本没跑起来）时兜底。 */
function commonBinDirs(): string[] {
  const home = homedir()
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || ''
    const localAppData = process.env.LOCALAPPDATA || ''
    const programFiles = process.env.ProgramFiles || ''
    return [
      appData ? join(appData, 'npm') : '',
      programFiles ? join(programFiles, 'nodejs') : '',
      localAppData ? join(localAppData, 'Programs', 'nodejs') : '',
      localAppData ? join(localAppData, 'fnm') : '',
      join(home, '.volta', 'bin'),
      join(home, 'AppData', 'Roaming', 'npm')
    ].filter(Boolean)
  }
  return [
    '/usr/local/bin',
    '/usr/local/sbin',
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.fnm', 'aliases', 'default', 'bin'),
    join(home, 'bin'),
    ...nvmBinDirs()
  ]
}

/** 合并 PATH 片段：去空、去重、保留先后顺序。 */
export function mergePath(parts: string[]): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of parts) {
    for (const dir of String(part || '').split(delimiter)) {
      const trimmed = dir.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out.join(delimiter)
}

/** 只保留真实存在的目录：不存在的目录只会拖慢子进程的命令查找。 */
export function existingPath(pathValue: string): string {
  return String(pathValue || '')
    .split(delimiter)
    .filter((dir) => dir && existsSync(dir))
    .join(delimiter)
}

let cached: Promise<string> | null = null

/** 与用户终端一致的 PATH。失败时退回「常见目录 + 当前进程 PATH」，不会抛错。 */
export function systemPath(): Promise<string> {
  if (!cached) {
    cached = (async () => {
      const base = process.env.PATH || ''
      if (process.platform === 'win32') return existingPath(mergePath([base, ...commonBinDirs()]))
      const shell = (process.env.SHELL || '/bin/zsh').trim() || '/bin/zsh'
      let shellPath = ''
      try {
        shellPath = existsSync(shell) ? await loginShellPath(shell) : ''
      } catch {
        // 登录 shell 起不来（配置报错、超时）就当没拿到，靠下面的常见目录兜底。
      }
      // 终端 PATH 在前（nvm 切版本后指到的那份优先），再补常见目录和进程自带的。
      return existingPath(mergePath([shellPath, ...commonBinDirs(), base]))
    })()
  }
  return cached
}

/** 只给测试用：清掉缓存。 */
export function resetSystemPathCache(): void {
  cached = null
}

/**
 * stdio 子进程最终用的 env：SDK 的安全默认环境 + 用户配置。
 * PATH 默认由 systemPath() 覆盖——SDK 的默认环境里本来就带 GUI 那份残缺 PATH，
 * 不能因为「有 PATH」就跳过补齐，那是打包后 spawn npx ENOENT 的真正原因。
 * 用户在连接器里显式配了 PATH 才听用户的。
 */
export async function buildStdioEnv(
  defaults: Record<string, string>,
  configEnv?: Record<string, string>
): Promise<Record<string, string>> {
  const env: Record<string, string> = { ...defaults, ...(configEnv || {}) }
  const userPath = (configEnv?.PATH || '').trim()
  env.PATH = userPath || (await systemPath())
  return env
}
