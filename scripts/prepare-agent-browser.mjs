/**
 * 把 agent-browser 的原生二进制按平台裁出来，交给 electron-builder 打进安装包。
 *
 * npm 包 agent-browser 会把所有平台的二进制（约 120MB）一起发下来。全部塞进 asar
 * 有两个问题：体积翻倍，而且 asar 里的文件没有执行位，spawn 会 EACCES。这里只把
 * 本次要发布的平台复制到 build/agent-browser/<平台>-<架构>/，补上 0755；
 * electron-builder.yml 再用 extraResources 按平台拷到 resources/agent-browser/。
 *
 * 运行时（src/main/browser/bin.ts）优先用这份内置二进制，用户机器上不装
 * agent-browser 也能跑。
 *
 * 用法：
 *   node scripts/prepare-agent-browser.mjs                      默认四个目标
 *   node scripts/prepare-agent-browser.mjs darwin-arm64 linux-x64  只准备指定平台
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkgDir = join(root, 'node_modules', 'agent-browser')
const binDir = join(pkgDir, 'bin')
const outRoot = join(root, 'build', 'agent-browser')

// 与 electron-builder.yml 的 target 一致：mac 只出 arm64，win / linux 出 x64。
// darwin-x64、linux-arm64 先备着，改 target 时不用再动脚本。
const DEFAULT_TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64']

const targets = process.argv.slice(2).filter(Boolean)
const wanted = targets.length > 0 ? targets : DEFAULT_TARGETS

if (!existsSync(binDir)) {
  console.error('[agent-browser] 找不到 node_modules/agent-browser，请先执行 npm install')
  process.exit(1)
}

const installed = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
const declared = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies?.['agent-browser']

if (declared && declared !== installed.version) {
  console.error(
    `[agent-browser] 依赖声明是 ${declared}，node_modules 里是 ${installed.version}：` +
      '两者不一致会让开发和安装包跑不同版本，先执行 npm install'
  )
  process.exit(1)
}

rmSync(outRoot, { recursive: true, force: true })

let prepared = 0
for (const target of wanted) {
  const ext = target.startsWith('win32-') ? '.exe' : ''
  // windows 没有原生 arm64 构建，npm 包只提供 x64，走系统模拟
  const sourceKey = target === 'win32-arm64' ? 'win32-x64' : target
  const source = join(binDir, `agent-browser-${sourceKey}${ext}`)
  if (!existsSync(source)) {
    console.error(`[agent-browser] 缺少 ${sourceKey} 的二进制：${source}`)
    process.exit(1)
  }
  const targetDir = join(outRoot, target)
  mkdirSync(targetDir, { recursive: true })
  const output = join(targetDir, `agent-browser${ext}`)
  copyFileSync(source, output)
  // npm 解包可能丢执行位；electron-builder 复制时会保留这里的 mode
  if (process.platform !== 'win32' || !ext) chmodSync(output, 0o755)
  writeFileSync(join(targetDir, 'VERSION'), `${installed.version}\n${target}\n`, 'utf8')
  prepared += 1
  console.log(`[agent-browser] ${target} → ${output.replace(root + '/', '')}（${installed.version}）`)
}

console.log(`[agent-browser] 已准备 ${prepared} 个平台，版本 ${installed.version}`)
