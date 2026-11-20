import * as os from 'os'
import * as path from 'path'

/**
 * 删除路径的保护规则。
 *
 * 只做「能不能删」的判定，不碰文件系统，所以可以单测。
 *
 * 三条硬规则：
 *  1. 没有路径能删掉工作目录本身、工作目录的祖先、或工作目录下的 .git；
 *  2. 系统目录本体及其内部一律不许删（工作目录本身落在这里时，工作目录内部放行，
 *     否则 /var/folders、/tmp 这类临时工作区根本没法用）；
 *  3. 用户主目录本体、家目录下的敏感目录（.ssh、Documents 等）只禁止整个删掉，
 *     里面单个文件仍然可删。
 */

/** 本体与内部都不许删的目录前缀（大小写按平台归一）。 */
const posixDeniedPrefixes = [
  '/System',
  '/Library',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/dev',
  '/cores',
  '/Applications',
  '/boot',
  '/proc',
  '/sys',
  '/run',
  '/opt',
  '/Network',
  '/private/etc',
  '/private/var/db',
  '/private/var/vm'
]

/** 只禁止删「它自己」的目录：里面的内容可能是正常的工作文件。 */
const posixDeniedSelf = [
  '/',
  '/tmp',
  '/private/tmp',
  '/var',
  '/private/var',
  '/Volumes',
  '/Users',
  '/home',
  '/mnt',
  '/media',
  '/srv',
  '/snap'
]

/** Windows 上本体与内部都禁止的目录（小写比较）。 */
const winDeniedPrefixes = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
  'c:\\system volume information',
  'c:\\$recycle.bin',
  'c:\\recovery',
  'c:\\boot'
]

/** Windows 上只禁止删自己的目录。 */
const winDeniedSelf = ['c:\\', 'c:\\users']

/** 家目录下这些目录不允许整个删掉（仍可删除其中单个文件）。 */
const sensitiveHomeDirs = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.config',
  '.claude',
  '.agents',
  '.every-buddy',
  '.local',
  'Library',
  'Documents',
  'Desktop',
  'Downloads',
  'Pictures',
  'Movies',
  'Music',
  'Public',
  'Application Support'
]

export interface GuardEnv {
  /** 当前平台，默认 process.platform。 */
  platform?: NodeJS.Platform
  /** 家目录，默认 os.homedir()。 */
  home?: string
  /** 工作目录的真实路径（解过软链接），用于临时目录这类 /var 符号链接场景。 */
  workspaceReal?: string
}

/** 给模型看的拒绝原因前缀，便于它换个做法而不是盲目重试。 */
export const RMDeniedPrefix = '删除被拒绝：'

/**
 * 校验一次删除目标，不合法直接抛错；返回规范化后的绝对路径，调用方应当用它去删。
 */
export function assertDeletable(target: string, workspace: string, env: GuardEnv = {}): string {
  const platform = env.platform || process.platform
  const home = (env.home || os.homedir() || '').trim()
  const raw = String(target || '').trim()
  if (!raw) throw new Error('path 不能为空')
  if (raw.includes('\u0000')) throw new Error('路径包含非法字符')

  const p = platform === 'win32' ? path.win32 : path.posix
  const abs = p.resolve(raw)
  const targetNorm = norm(abs, platform)
  if (!targetNorm) throw new Error('路径无效')

  if (p.parse(abs).root === abs) throw new Error(`不允许删除文件系统根目录：${abs}`)

  // 工作目录：本体、祖先、.git 内部一律不许删
  const workspaceAbs = p.resolve(String(workspace || '').trim())
  const workspaceReal = env.workspaceReal ? p.resolve(env.workspaceReal) : ''
  if (targetNorm === norm(workspaceAbs, platform)) {
    throw new Error(`不允许删除工作目录本身：${abs}`)
  }
  if (
    within(workspaceAbs, abs, platform) ||
    (workspaceReal && within(workspaceReal, abs, platform))
  ) {
    throw new Error(`不允许删除工作目录的上级目录：${abs}`)
  }
  for (const gitRoot of [
    p.join(workspaceAbs, '.git'),
    workspaceReal ? p.join(workspaceReal, '.git') : ''
  ]) {
    if (gitRoot && within(abs, gitRoot, platform)) {
      throw new Error(`不允许删除工作目录的 .git：${abs}`)
    }
  }

  // 工作目录内部放行：用户指定的工作区就是它的合法范围
  const inWorkspace =
    within(abs, workspaceAbs, platform) ||
    (workspaceReal ? within(abs, workspaceReal, platform) : false)
  if (inWorkspace) return abs

  const deniedSelf = platform === 'win32' ? winDeniedSelf : posixDeniedSelf
  const deniedPrefix = platform === 'win32' ? winDeniedPrefixes : posixDeniedPrefixes
  for (const root of deniedSelf) {
    if (targetNorm === norm(root, platform)) throw new Error(`不允许删除系统目录：${root}`)
  }
  for (const root of deniedPrefix) {
    if (within(abs, root, platform)) throw new Error(`不允许删除系统目录：${root}`)
  }

  // /Users/xxx、C:\Users\xxx 这一层就是某个用户的家目录
  const usersRoot = platform === 'win32' ? 'c:\\users' : '/Users'
  if (within(abs, usersRoot, platform) && depth(abs, platform) <= depth(usersRoot, platform) + 1) {
    throw new Error(`不允许删除用户目录：${abs}`)
  }

  if (home) {
    const homeAbs = p.resolve(home)
    if (targetNorm === norm(homeAbs, platform)) {
      throw new Error(`不允许删除用户主目录：${abs}`)
    }
    for (const name of sensitiveHomeDirs) {
      const protectedAbs = p.join(homeAbs, name)
      if (targetNorm === norm(protectedAbs, platform)) {
        throw new Error(`不允许删除受保护目录：${protectedAbs}`)
      }
    }
  }

  return abs
}

function sep(platform: NodeJS.Platform): string {
  return platform === 'win32' ? '\\' : '/'
}

function norm(value: string, platform: NodeJS.Platform): string {
  const joined = value
    .split(/[\\/]+/)
    .join(sep(platform))
    .replace(/[\\/]+$/, '')
  return platform === 'win32' ? joined.toLowerCase() : joined
}

/** 路径是否在 base 之内（含 base 本身）。 */
function within(target: string, base: string, platform: NodeJS.Platform): boolean {
  const t = norm(target, platform)
  const b = norm(base, platform)
  if (!b) return false
  if (t === b) return true
  return t.startsWith(b.endsWith(sep(platform)) ? b : b + sep(platform))
}

function depth(value: string, platform: NodeJS.Platform): number {
  return norm(value, platform).split(sep(platform)).filter(Boolean).length
}
