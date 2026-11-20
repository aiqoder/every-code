import { execFile } from 'child_process'
import { statSync } from 'fs'
import { resolve } from 'path'

/** 只用来读取目录的 Git 远端地址，不修改仓库；所有路径都按参数传，不拼 shell。 */
function run(args: string[]): Promise<string> {
  return new Promise((done) => {
    execFile(
      'git',
      args,
      { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        done(error ? '' : String(stdout || '').trim())
      }
    )
  })
}

/** 本机是否装了 git；探测一次后缓存，安装状态不会在进程内反复变化。 */
let gitAvailable: boolean | null = null

async function hasGit(): Promise<boolean> {
  if (gitAvailable === null) gitAvailable = Boolean(await run(['--version']))
  return gitAvailable
}

/**
 * 读取目录的 Git 远端地址：优先 origin，没有 origin 时取第一个远端。
 * 不是目录、不是仓库、没装 git 都返回空串。
 */
export async function gitRemoteOf(input: string): Promise<string> {
  const raw = (input || '').trim()
  if (!raw) return ''
  const abs = resolve(raw)
  try {
    if (!statSync(abs).isDirectory()) return ''
  } catch {
    return ''
  }
  if (!(await hasGit())) return ''

  // 用 git config 读原始配置，避免 remote get-url 按 insteadOf 改写地址。
  const origin = await run(['-C', abs, 'config', '--get', 'remote.origin.url'])
  if (origin) return origin

  const names = (await run(['-C', abs, 'remote']))
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
  const first = names[0]
  if (!first) return ''
  return run(['-C', abs, 'config', '--get', `remote.${first}.url`])
}
