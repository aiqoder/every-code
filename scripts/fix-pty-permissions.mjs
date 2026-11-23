/**
 * node-pty 的 spawn-helper 必须是可执行文件，否则 macOS/Linux 上 spawn 会报
 * `posix_spawnp failed`。某些 npm 镜像/解包流程会丢掉 tarball 里的执行位，
 * 装完补一次 chmod 比让开发者在报错里自己猜要省事。
 *
 * Windows 没有这个文件，直接跳过。
 */
import { chmodSync, existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const prebuilds = join(root, 'node_modules', 'node-pty', 'prebuilds')
  if (existsSync(prebuilds)) {
    let fixed = 0
    for (const arch of readdirSync(prebuilds)) {
      const helper = join(prebuilds, arch, 'spawn-helper')
      if (!existsSync(helper)) continue
      if (statSync(helper).mode & 0o111) continue
      chmodSync(helper, 0o755)
      fixed += 1
    }
    if (fixed > 0) console.log(`[node-pty] 补上 ${fixed} 个 spawn-helper 的执行权限`)
  }
}
