import type { Manifest } from './manifest'
import { PROMPT_FILE } from './manifest'

const maxUiBytes = 8 * 1024 * 1024
const uiTypes = new Set([
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'json',
  'map',
  'txt',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'wasm'
])

/**
 * 包内容检查：系统提示词、技能、配置界面。
 *
 * 安装在解压前用这套规则，打包输出在落盘前也用同一套规则，
 * 保证「导出」出来的 .cpk 一定能再装回去。工具模块要落盘才能 require，
 * 由 install.ts 在临时目录里补做。
 */
export function assertPackageContent(files: Map<string, Uint8Array>, manifest: Manifest): void {
  if (!files.has(PROMPT_FILE)) throw new Error(`包内缺少系统提示词文件: ${PROMPT_FILE}`)
  assertSkills(files, manifest)
  assertUi(files)
}

function assertSkills(files: Map<string, Uint8Array>, manifest: Manifest): void {
  const declared = manifest.skills.length > 0 ? manifest.skills : discoveredSkills(files)
  for (const name of declared) {
    if (!files.has(`skills/${name}/SKILL.md`)) throw new Error(`技能 ${name} 缺少 SKILL.md`)
  }
}

function discoveredSkills(files: Map<string, Uint8Array>): string[] {
  const found = new Set<string>()
  for (const name of files.keys()) {
    if (!name.startsWith('skills/')) continue
    const rest = name.slice('skills/'.length)
    const slash = rest.indexOf('/')
    if (slash > 0) found.add(rest.slice(0, slash))
  }
  return [...found]
}

/**
 * 配置界面约定：包内 ui/index.html 是入口，其余文件都是它引用的静态资源。
 * 只允许相对路径，宿主通过 ecpkg:// 协议按需读取，不执行任何包内代码在主进程。
 */
function assertUi(files: Map<string, Uint8Array>): void {
  let total = 0
  let hasUi = false
  for (const [name, bytes] of files) {
    if (name !== 'ui' && !name.startsWith('ui/')) continue
    hasUi = true
    total += bytes.byteLength
    if (name.endsWith('/')) continue
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    if (name.lastIndexOf('.') <= name.lastIndexOf('/')) {
      throw new Error(`ui 目录里不能有没后缀的文件: ${name}`)
    }
    if (!uiTypes.has(ext)) throw new Error(`ui 目录不支持 .${ext} 文件: ${name}`)
  }
  if (!hasUi) return
  if (total > maxUiBytes) throw new Error('ui 目录超过 8MB')
  if (!files.has('ui/index.html')) throw new Error('包内有 ui 目录时必须提供 ui/index.html')
}
