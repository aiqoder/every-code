import { spawn } from 'child_process'
import { openSync, readSync, closeSync, statSync } from 'fs'
import { isAbsolute, join, resolve, sep } from 'path'
import { builtinAgentsRoot } from '../package/builtin'
import { envForSkillFolder, withRuntimeEnv } from '../package/redact'

const maxReadBytes = 1 << 20
const maxOutput = 64 * 1024

/** 服务端下发的内置技能目录前缀：builtin:<包>/<技能>。 */
const builtinFolderPrefix = 'builtin:'

/**
 * 内置技能的 markdown 由服务端直接返回，客户端只执行技能脚本。
 * 虚拟目录指向随软件发布的资源目录；普通目录原样返回。
 */
export function resolveSkillFolder(folder: string): string {
  const trimmed = (folder || '').trim()
  if (!trimmed.startsWith(builtinFolderPrefix)) return trimmed
  const parts = trimmed
    .slice(builtinFolderPrefix.length)
    .split('/')
    .filter((part) => part && part !== '.')
  if (parts.length !== 2 || parts.some((part) => part === '..')) {
    throw new Error('内置技能目录无效')
  }
  const [pkg, skill] = parts
  return join(builtinAgentsRoot(), pkg, 'skills', skill)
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

/** 在技能目录中执行脚本，合并标准输出和标准错误。 */
export async function runScript(
  folder: string,
  script: string,
  args: string[],
  stdin: string
): Promise<string> {
  const abs = resolveUnder(resolveSkillFolder(folder), script)
  const root = resolve(resolveSkillFolder(folder))
  const command = scriptCommand(abs, args)
  const env = envForSkillFolder(root)
  const output = await withRuntimeEnv(
    env,
    () =>
      new Promise<string>((done, reject) => {
        const child = spawn(command.bin, command.args, {
          cwd: root,
          env: { ...process.env, ...env },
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
          reject(err)
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          if (code === 0) {
            done(clip(text))
            return
          }
          const trimmed = text.trim()
          reject(new Error(trimmed ? `执行 ${script} 失败: ${clip(trimmed)}` : `执行 ${script} 失败`))
        })
        if (stdin) child.stdin.write(stdin)
        child.stdin.end()
      })
  )
  return output
}

function scriptCommand(abs: string, args: string[]): { bin: string; args: string[] } {
  const ext = abs.slice(abs.lastIndexOf('.')).toLowerCase()
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    return { bin: 'node', args: [abs, ...args] }
  }
  if (ext === '.py') return { bin: 'python3', args: [abs, ...args] }
  if (ext === '.sh') return { bin: 'sh', args: [abs, ...args] }
  return { bin: abs, args }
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
