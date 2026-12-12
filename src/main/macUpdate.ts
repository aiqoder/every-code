import { execFile, spawn } from 'child_process'
import { app, shell } from 'electron'
import { constants, existsSync, type Dirent } from 'fs'
import { access, mkdtemp, readdir, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve, sep } from 'path'
import { promisify } from 'util'
import { buildMacInstallScript } from '../shared/macInstallScript'
import { updatesDir } from './loop/paths'

const execFileAsync = promisify(execFile)

let installStarted = false
/** 下载好的更新包路径，由 updater 在 update-downloaded 时写入。 */
let pendingZip: string | null = null
let pendingVersion = ''

export function macInstallInProgress(): boolean {
  return installStarted
}

/** 记录 electron-updater 实际落到 updates 目录的下载结果，安装时直接用它。 */
export function rememberDownloadedUpdate(files: string[], version: string): void {
  const zip = files.find((file) => file.toLowerCase().endsWith('.zip'))
  if (zip) {
    pendingZip = zip
    pendingVersion = version
  }
}

/**
 * 没有开发者证书时更新包是 ad-hoc 签名。`codesign --verify` 能过，但 Gatekeeper
 * 仍可能以「已损坏」拦下。这时不替换正在运行的应用，改为把新 .app、双击即可
 * 运行的安装脚本和说明交给用户。
 */
export interface MacManualInstallInfo {
  version: string
  /** 已解包出来的新 .app。 */
  stagedApp: string
  /** 双击运行的安装脚本（.command）：输入一次开机密码即可完成替换。 */
  installer: string
  /** 同目录下写好的安装说明。 */
  readme: string
}

/** 安装脚本文件名，界面上按这个名字引导用户双击。 */
const INSTALLER_NAME = '双击安装更新.command'

async function newestZip(dir: string): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[])
  const zips = names.filter((name) => name.endsWith('.zip') && !name.startsWith('temp-'))
  if (zips.length === 0) return null
  const ranked = await Promise.all(
    zips.map(async (name) => {
      const file = join(dir, name)
      const info = await stat(file)
      return { file, mtimeMs: info.mtimeMs }
    })
  )
  ranked.sort((left, right) => right.mtimeMs - left.mtimeMs)
  return ranked[0].file
}

/** 优先用下载结果，其次在 electron-updater 的下载目录里找最近一份。 */
async function resolveZip(): Promise<string> {
  if (pendingZip && existsSync(pendingZip)) return pendingZip
  const root = updatesDir()
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => [] as Dirent[])
  // 目录结构是 <updates>/<updaterCacheDirName>/pending/update.zip，逐层找。
  for (const entry of dirs) {
    if (!entry.isDirectory() || entry.name.startsWith('extract-')) continue
    const found = await newestZip(join(root, entry.name, 'pending'))
    if (found) return found
    const direct = await newestZip(join(root, entry.name))
    if (direct) return direct
  }
  const top = await newestZip(root)
  if (top) return top
  throw new Error('找不到已下载的更新包，请重新下载')
}

function currentAppBundle(): string {
  const bundle = resolve(app.getPath('exe'), '..', '..', '..')
  if (!bundle.endsWith('.app')) throw new Error('无法定位当前应用')
  if (bundle.includes(`${sep}AppTranslocation${sep}`)) {
    throw new Error('请先把 Every Buddy 拖到「应用程序」文件夹，再安装更新')
  }
  return bundle
}

async function run(command: string, args: string[]): Promise<void> {
  try {
    await execFileAsync(command, args)
  } catch (error) {
    const stderr =
      error && typeof error === 'object' && 'stderr' in error ? String(error.stderr).trim() : ''
    const message = error instanceof Error ? error.message : '命令失败'
    throw new Error(stderr || message, { cause: error })
  }
}

/** 把 zip 解到 updates 下的临时目录，返回解出来的 .app 路径。 */
async function extractApp(zipPath: string): Promise<string> {
  const extractDir = await mkdtemp(join(updatesDir(), 'extract-'))
  try {
    await run('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir])
    const appName = (await readdir(extractDir)).find((name) => name.endsWith('.app'))
    if (!appName) throw new Error('更新包里没有应用')
    return join(extractDir, appName)
  } catch (error) {
    await rm(extractDir, { recursive: true, force: true })
    throw error
  }
}

/** 校验 app 的签名，通过返回 ''，失败返回错误信息。 */
async function verifyApp(stagedApp: string): Promise<string> {
  try {
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', stagedApp])
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : '签名无效'
  }
}

async function writeInstaller(dir: string, stagedApp: string, targetApp: string): Promise<string> {
  const installer = join(dir, INSTALLER_NAME)
  await writeFile(installer, buildMacInstallScript({ sourceApp: stagedApp, targetApp }), {
    mode: 0o755
  })
  return installer
}

async function writeInstallReadme(
  dir: string,
  stagedApp: string,
  installer: string,
  adhoc: boolean
): Promise<string> {
  const readme = join(dir, '安装说明.txt')
  const cause = adhoc
    ? '这个应用没有使用 Apple 开发者证书签名。'
    : '更新包的签名没有通过校验，可能已损坏；如果是我们发布的包，属于签名缺失的情况。'
  const body = `Every Buddy 更新包（手动安装）

${cause}这不是文件真的损坏，应用内无法直接替换自己，需要手动完成这一步。

最简单的安装方法：
1. 双击同一文件夹里的「${INSTALLER_NAME}」。
   ${installer}
2. 在弹出的系统对话框里输入一次开机密码，等窗口显示「完成。」即可。

脚本会自动退出旧版本、替换应用、去掉系统的隔离标记，并重新打开 Every Buddy。

如果脚本无法运行，也可以手动安装：
1. 把下面这个应用拖到「应用程序」文件夹，替换旧版本：
   ${stagedApp}
2. 打开「终端」，执行一次：
   sudo xattr -dr com.apple.quarantine "/Applications/Every Buddy.app"
3. 再次打开 Every Buddy 即可。

如果仍被拦截：系统设置 → 隐私与安全性 → 安全性，
在「已阻止打开 Every Buddy」下方点「仍要打开」。
`
  await writeFile(readme, body, 'utf8')
  return readme
}

async function scheduleSwap(bundlePath: string, stagedApp: string): Promise<void> {
  const script = `#!/bin/bash
set -euo pipefail
pid="$1"
target="$2"
source="$3"
backup="\${target}.previous"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 300 ]; then
    exit 1
  fi
  sleep 0.2
done
rm -rf "$backup"
if ! /bin/mv "$target" "$backup"; then
  exit 1
fi
if ! /bin/mv "$source" "$target"; then
  /bin/mv "$backup" "$target" || true
  exit 1
fi
/usr/bin/xattr -dr com.apple.quarantine "$target" || true
rm -rf "$backup"
/usr/bin/open "$target"
`
  const scriptPath = join(tmpdir(), `every-code-swap-${process.pid}.sh`)
  await writeFile(scriptPath, script, { mode: 0o700 })
  const child = spawn('/bin/bash', [scriptPath, String(process.pid), bundlePath, stagedApp], {
    detached: true,
    stdio: 'ignore'
  })
  child.unref()
  setTimeout(() => app.quit(), 200)
}

/**
 * 安装已下载的 macOS 更新。
 *
 * - 应用带正式开发者证书、更新包签名也校验通过：后台脚本替换当前 .app 并重启。
 * - 应用是 ad-hoc 签名（没有证书）或更新包签名损坏：不强行替换。ad-hoc 的应用
 *   即便自动替换成功，也可能被 Gatekeeper 以「已损坏」拦下；改为把新 .app、
 *   双击运行的安装脚本和说明放到 updates 目录，由界面引导用户完成安装。
 *   走脚本时用系统密码对话框提权，所以「/Applications 当前用户不可写」也不再是
 *   阻断条件。
 */
export async function installDownloadedMacApp(options: {
  adhoc: boolean
}): Promise<MacManualInstallInfo | null> {
  if (installStarted) return null
  installStarted = true
  try {
    const bundle = currentAppBundle()
    const zipPath = await resolveZip()
    const staged = await extractApp(zipPath)

    const verifyError = await verifyApp(staged)
    // 无证书的应用、或签名损坏的更新包，都走手动安装，不再自动替换。
    if (options.adhoc || verifyError) {
      const dir = resolve(staged, '..')
      const installer = await writeInstaller(dir, staged, bundle)
      const readme = await writeInstallReadme(dir, staged, installer, options.adhoc)
      installStarted = false
      return {
        version: pendingVersion || app.getVersion(),
        stagedApp: staged,
        installer,
        readme
      }
    }

    try {
      await access(resolve(bundle, '..'), constants.W_OK)
    } catch {
      throw new Error('没有权限替换当前应用。请把 Every Buddy 移到「应用程序」文件夹后再更新')
    }
    await scheduleSwap(bundle, staged)
    return null
  } catch (error) {
    installStarted = false
    throw error
  }
}

/** 在访达里选中待双击的安装脚本，并打开安装说明。 */
export function revealManualInstall(info: MacManualInstallInfo): void {
  shell.showItemInFolder(info.installer)
  void shell.openPath(info.readme)
}

/** 清理 updates 下旧的解包目录，防止越滚越大。 */
export async function cleanStaleUpdateExtracts(): Promise<void> {
  const dir = updatesDir()
  const names = await readdir(dir).catch(() => [] as string[])
  await Promise.all(
    names
      .filter((name) => name.startsWith('extract-'))
      .map((name) => rm(join(dir, name), { recursive: true, force: true }).catch(() => undefined))
  )
}
