import { spawn } from 'child_process'
import { accessSync, constants, openSync, readSync, closeSync, statSync } from 'fs'
import { delimiter, isAbsolute, join, resolve, sep } from 'path'
import { systemPath } from '../mcp/env'
import { envForSkillFolder, withRuntimeEnv } from '../package/redact'

const maxReadBytes = 1 << 20
const maxOutput = 64 * 1024
/** 解释器文件名。Windows 上没有扩展名就找不到。 */
const nodeNames = process.platform === 'win32' ? ['node.exe'] : ['node']

/**
 * 技能目录一律用本机真实路径。客户端不再携带内置技能资源，
 * 服务端下发的技能正文只用于展示，脚本由服务端指定本机目录执行。
 */
export function resolveSkillFolder(folder: string): string {
  const trimmed = (folder || '').trim()
  if (trimmed.startsWith('builtin:')) throw new Error('客户端没有内置技能，目录无效')
  return trimmed
}

/** 读取技能目录内的 markdown。file 为空时读 SKILL.md。 */
export async function readMarkdown(folder: string, file: string): Promise<string> {
  const name = (file || '').trim() || 'SKILL.md'
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
  if (ext !== '.md' && ext !== '.markdown') {
    throw new Error('file 只能是 markdown 文件')
  }
  const abs = resolveUnder(resolveSkillFolder(folder), name)
  const fd = openSync(abs, 'r')
  try {
    const buf = Buffer.alloc(maxReadBytes + 1)
    const n = readSync(fd, buf, 0, buf.length, 0)
    if (n > maxReadBytes) throw new Error(`${name} 超过 1MB`)
    return buf.subarray(0, n).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

/**
 * 在技能目录中执行脚本，合并标准输出和标准错误。
 *
 * 打包后的应用由 Finder / Dock 启动，只继承 launchd 的系统 PATH
 * （macOS 上就是 /usr/bin:/bin:/usr/sbin:/sbin）。Homebrew、nvm、fnm、Volta
 * 装的 node 都不在里面，所以 spawn('node') 必然 ENOENT——开发时从终端启动，
 * PATH 是完整的那份，这个问题只在生产包里暴露。
 *
 * 两件事一起做：子进程的 PATH 换成「用户终端里那份」，脚本里再调 npm / git
 * 也能找到；`.js` 的解释器先按这份 PATH 找真实的 node，找不到才退回 Electron
 * 自带的 Node 运行时（process.execPath + ELECTRON_RUN_AS_NODE），
 * 保证用户没装 Node 也能跑技能脚本。
 */
export async function runScript(
  folder: string,
  script: string,
  args: string[],
  stdin: string
): Promise<string> {
  const abs = resolveUnder(resolveSkillFolder(folder), script)
  const root = resolve(resolveSkillFolder(folder))
  const command = await scriptCommand(abs, args)
  const env = envForSkillFolder(root)
  const searchPath = await systemPath()
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env, PATH: searchPath }
  // 父进程被当作 Node 调用时也会带这个开关，子进程不能无条件继承：
  // 只有走 Electron 内置运行时的那次才是真要它。
  delete childEnv.ELECTRON_RUN_AS_NODE
  Object.assign(childEnv, command.env)
  const output = await withRuntimeEnv(
    env,
    () =>
      new Promise<string>((done, reject) => {
        const child = spawn(command.bin, command.args, {
          cwd: root,
          env: childEnv,
          stdio: ['pipe', 'pipe', 'pipe']
        })
        let text = ''
        const push = (chunk: Buffer): void => {
          text += chunk.toString('utf8')
        }
        child.stdout.on('data', push)
        child.stderr.on('data', push)
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
        }, 120_000)
        child.on('error', (err) => {
          clearTimeout(timer)
          reject(explain(err, script, command))
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          if (code === 0) {
            done(clip(text))
            return
          }
          const trimmed = text.trim()
          reject(
            new Error(trimmed ? `执行 ${script} 失败: ${clip(trimmed)}` : `执行 ${script} 失败`)
          )
        })
        if (stdin) child.stdin.write(stdin)
        child.stdin.end()
      })
  )
  return output
}

interface ScriptCommand {
  bin: string
  args: string[]
  /** 只补给它这个子进程的环境变量。 */
  env: Record<string, string>
}

async function scriptCommand(abs: string, args: string[]): Promise<ScriptCommand> {
  const ext = abs.slice(abs.lastIndexOf('.')).toLowerCase()
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    const node = await resolveNode()
    return {
      bin: node,
      args: [abs, ...args],
      // 只有走 Electron 内置运行时才需要这个开关；真实 node 不认它。
      env: node === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}
    }
  }
  if (ext === '.py') return { bin: 'python3', args: [abs, ...args], env: {} }
  if (ext === '.sh') return { bin: 'sh', args: [abs, ...args], env: {} }
  return { bin: abs, args, env: {} }
}

/**
 * 找 node 解释器，导出的目的是给单测覆盖分支。
 *
 * 1. EVERYCODE_NODE 显式指定就用它（写错了直接报错，不静默换成别的版本）；
 * 2. 按补齐后的 PATH 找真实的 node —— 和用户终端里跑出来的是同一个版本；
 * 3. 都没有就用 Electron 自带的 Node（v22+），装了客户端就能跑脚本。
 */
export async function resolveNode(): Promise<string> {
  const override = (process.env.EVERYCODE_NODE || '').trim()
  if (override) {
    if (!executableFile(override)) throw new Error(`EVERYCODE_NODE 指向的文件不存在: ${override}`)
    return override
  }
  const found = findOnPath(await systemPath(), nodeNames)
  return found || process.execPath
}

/** 在 PATH 里找一个可直接执行的文件，返回绝对路径；找不到返回空串。 */
function findOnPath(pathValue: string, names: string[]): string {
  for (const dir of String(pathValue || '').split(delimiter)) {
    if (!dir) continue
    for (const name of names) {
      const full = join(dir, name)
      if (executableFile(full)) return full
    }
  }
  return ''
}

function executableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false
    // Windows 没有执行位，有文件就算。
    if (process.platform !== 'win32') accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** ENOENT 时说清楚缺什么，而不是把 node ENOENT 原样丢给模型和用户。 */
function explain(err: NodeJS.ErrnoException, script: string, command: ScriptCommand): Error {
  if (err.code !== 'ENOENT') return err
  return new Error(
    `执行 ${script} 失败: 找不到解释器 ${command.bin}。` +
      '已按用户终端的 PATH 与常见安装目录查找；也可用环境变量 EVERYCODE_NODE 指定 node 路径'
  )
}

function resolveUnder(folder: string, rel: string): string {
  const rootInput = folder.trim()
  const file = rel.trim().replace(/\\/g, '/')
  if (!rootInput) throw new Error('技能目录未配置')
  if (!file || file === '.') throw new Error('路径不能为空')
  if (isAbsolute(file) || /^[A-Za-z]:/.test(file)) {
    throw new Error('路径必须相对技能目录')
  }
  const cleaned = file.replace(/^\.\/+/, '')
  if (cleaned === '..' || cleaned.startsWith('../') || cleaned.split('/').includes('..')) {
    throw new Error('路径不能逃出技能目录')
  }
  const root = resolve(rootInput)
  let info
  try {
    info = statSync(root)
  } catch {
    throw new Error('技能目录不存在')
  }
  if (!info.isDirectory()) throw new Error('技能目录不存在')
  const abs = resolve(join(root, cleaned))
  if (abs !== root && !abs.startsWith(root + sep)) {
    throw new Error('路径不能逃出技能目录')
  }
  return abs
}

function clip(value: string): string {
  if (value.length <= maxOutput) return value
  return value.slice(0, maxOutput) + '\n…(输出已截断)'
}
