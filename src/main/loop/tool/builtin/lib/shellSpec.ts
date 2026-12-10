import { execFileSync } from 'child_process'
import { statSync } from 'fs'
import { homedir } from 'os'
import { basename, delimiter, isAbsolute, join } from 'path'

/**
 * shell 选型与工作目录解析。
 *
 * 终端面板（main/terminal）和 AI 的 shell_exec 工具共用这一份：
 * 两边如果各写一套，迟早会出现「用户终端里跑的是 zsh，AI 跑的是 sh」这种错位。
 */

export interface ShellSpec {
  file: string
  args: string[]
  /** 展示名：zsh / bash / PowerShell 7 / cmd */
  label: string
}

function executableFile(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** 在 PATH 里找一个可执行文件；给 Windows 的 pwsh.exe / powershell.exe 用。 */
function findOnPath(names: string[]): string | null {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const name of names) {
    if (isAbsolute(name)) {
      if (executableFile(name)) return name
      continue
    }
    for (const dir of dirs) {
      const full = join(dir, name)
      if (executableFile(full)) return full
    }
  }
  return null
}

/**
 * 解析顺序：
 * - 用户显式指定 EVERYCODE_TERMINAL_SHELL 就听他的（三端一致）
 * - Windows：pwsh → powershell → ComSpec(cmd)
 * - macOS：$SHELL → /bin/zsh → /bin/bash → /bin/sh
 * - Linux：$SHELL → /bin/bash → /bin/sh
 * 统一加 -l（登录 shell），保证 PATH 和用户平时开的终端一致。
 */
export function resolveShell(): ShellSpec {
  const override = (process.env.EVERYCODE_TERMINAL_SHELL ?? '').trim()
  if (override) {
    return {
      file: override,
      args: process.platform === 'win32' ? [] : ['-l'],
      label: basename(override).replace(/\.exe$/i, '')
    }
  }

  if (process.platform === 'win32') {
    const pwsh = findOnPath(['pwsh.exe', 'pwsh'])
    if (pwsh) return { file: pwsh, args: ['-NoLogo'], label: 'PowerShell 7' }
    const powershell = findOnPath(['powershell.exe'])
    if (powershell) return { file: powershell, args: ['-NoLogo'], label: 'PowerShell' }
    const cmd = (process.env.ComSpec ?? '').trim() || findOnPath(['cmd.exe']) || 'cmd.exe'
    return { file: cmd, args: [], label: 'cmd' }
  }

  const candidates = [
    (process.env.SHELL ?? '').trim(),
    process.platform === 'darwin' ? '/bin/zsh' : '',
    '/bin/bash',
    '/bin/sh'
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (executableFile(candidate)) {
      return { file: candidate, args: ['-l'], label: basename(candidate) }
    }
  }
  return { file: '/bin/sh', args: ['-l'], label: 'sh' }
}

/** 工作目录：传进来且确实是个目录就用，否则落到 home。 */ export function resolveCwd(
  input: unknown
): string {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw && isAbsolute(raw)) {
    try {
      if (statSync(raw).isDirectory()) return raw
    } catch {
      // 目录被删了就回退
    }
  }
  const home = (process.env.HOME || process.env.USERPROFILE || '').trim()
  if (home && executableFile(home)) return home
  return homedir()
}

export interface ShellEnvOptions {
  /** 终端类型名；pty 模式和面板都给 xterm-256color */
  term?: string
  /**
   * 是否允许彩色输出，默认开。
   * 注意这是「给谁看」的开关，不是「模型读什么」的开关：AI 的 pty 也要开，
   * 镜像出来的终端页签才有颜色；返回给模型前由 normalizeTtyOutput 统一剥掉 ANSI。
   */
  color?: boolean
  /**
   * 非交互（AI 跑命令）：有 tty 之后 git log / man 会拉起分页器，等人按 q 才结束。
   * 没人按键，强制走 cat。
   */
  noPager?: boolean
}

export function buildShellEnv(options: ShellEnvOptions = {}): Record<string, string> {
  const { term = 'xterm-256color', color = true, noPager = false } = options
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  env.TERM = term
  if (color) {
    env.COLORTERM = 'truecolor'
    // 父进程带下来的关闭开关会一路压掉颜色（GUI 启动环境里可能残留），终端页签要看得见。
    delete env.NO_COLOR
    if (env.CLICOLOR === '0') delete env.CLICOLOR
    if (env.CLICOLOR_FORCE === '0') delete env.CLICOLOR_FORCE
    if (env.FORCE_COLOR === '0') delete env.FORCE_COLOR
    // macOS 自带 ls 默认不上色（要 -G 或 CLICOLOR）；AI 的登录 shell 不读 .zshrc，
    // 拿不到用户 alias，这里补一个默认开关，用户自己设过的值不覆盖。
    if (!env.CLICOLOR && !env.NO_COLOR) env.CLICOLOR = '1'
  } else {
    env.NO_COLOR = '1'
    env.CLICOLOR = '0'
    env.CLICOLOR_FORCE = '0'
    env.FORCE_COLOR = '0'
  }
  if (noPager) {
    env.PAGER = 'cat'
    env.GIT_PAGER = 'cat'
    env.SYSTEMD_PAGER = 'cat'
  }
  // Electron 注入的这两个变量会让子进程里的 node 走错分支。
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  // Linux 容器里常常没有 LANG，中文输出会变成问号。
  if (!env.LANG && !env.LC_ALL) env.LANG = 'en_US.UTF-8'
  return env
}

/** 只要能拿 pid、能 kill 就行：node-pty 的 IPty 和测试桩都满足。 */
export interface KillablePty {
  pid: number
  kill(signal?: string): void
}

/**
 * Windows 上没有进程组，`kill(-pgid)` 会直接抛错；`process.kill(pid)` 只死自己。
 * taskkill 的 /T 是唯一能一次带走整棵子树的手段（实测：pty 的 shell 和它拉起的
 * node 一起没，端口随即释放）。
 */
export function taskkillTree(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      timeout: 15_000,
      stdio: 'ignore',
      windowsHide: true
    })
    return true
  } catch {
    // 进程可能已经自己退了，或者权限不够
    return false
  }
}

/**
 * 结束一个 pty 会话，连同它的子孙进程。
 *
 * forkpty 出来的子进程是新的会话首进程（setsid），所以它的 pid 同时也是进程组号。
 * 只 kill 自己会把 shell 干掉、留下它拉起的 npm / node（关页签后端口还被占着）。
 *
 * 光靠组杀还不够：子进程里如果自己 setsid 过（少数 daemon 会这么干），就脱离了
 * 原进程组。所以先拍一张进程树快照（ps 一次，约 10ms），组杀之后把快照里剩下的
 * pid 逐个补杀——顺序借自 CodeBuddy 的 killProcessGroupTree。
 *
 * Windows 走 taskkill /T：node-pty 的 kill() 在那边是空操作（conpty 只关伪控制台，
 * 不杀进程），不换手段的话「结束」按钮点了等于没点。
 */
export function killPtyTree(proc: KillablePty): void {
  const pid = proc.pid
  if (process.platform === 'win32') {
    // 注意：node-pty 在 Windows 上 kill() 是空操作（conpty 只关伪控制台，不杀进程），
    // 所以必须走 taskkill，否则「结束」按钮点了等于没点。
    if (pid > 0 && taskkillTree(pid)) return
    try {
      proc.kill('SIGKILL')
    } catch {
      // 进程可能已经自己退了
    }
    return
  }
  if (pid <= 0) {
    try {
      proc.kill('SIGKILL')
    } catch {
      // 进程可能已经自己退了
    }
    return
  }
  const descendants = snapshotDescendants(pid)
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // 组已经没了，或者不是组首进程
  }
  for (const child of descendants) {
    try {
      process.kill(child, 'SIGKILL')
    } catch {
      // 已经跟着组杀一起没了
    }
  }
  try {
    proc.kill('SIGKILL')
  } catch {
    // 进程可能已经自己退了
  }
}

/** 从 ps 的 pid/ppid 表里收集某个 pid 的全部后代；ps 不可用时返回空表，退回组杀。 */
function snapshotDescendants(rootPid: number): number[] {
  let table: string
  try {
    table = execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000 })
  } catch {
    return []
  }
  const children = new Map<number, number[]>()
  for (const line of table.split('\n')) {
    const [pidText, ppidText] = line.trim().split(/\s+/)
    const pid = Number(pidText)
    const ppid = Number(ppidText)
    if (!pid || !ppid) continue
    const list = children.get(ppid)
    if (list) list.push(pid)
    else children.set(ppid, [pid])
  }
  const found: number[] = []
  const stack = [rootPid]
  while (stack.length > 0) {
    const current = stack.pop() as number
    for (const child of children.get(current) ?? []) {
      if (found.includes(child)) continue
      found.push(child)
      stack.push(child)
    }
  }
  return found
}
