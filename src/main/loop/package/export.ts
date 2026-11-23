import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { extname, join, resolve } from 'path'
import { zipSync } from 'fflate'
import { PROMPT_FILE, parseManifest } from './manifest'
import { findRecord, recordRoot } from './store'
import { assertPackageContent } from './verify'

/** 与安装端一致的上限，超了打出来的包也装不回去。 */
const maxZipBytes = 32 * 1024 * 1024
const maxRawBytes = 64 * 1024 * 1024
const maxFiles = 4000

/** 打包时跳过的目录：依赖、虚拟环境、缓存与 macOS 元数据。 */
const skipDirs = new Set(['__MACOSX', 'node_modules', 'venv', '__pycache__', '.git'])
/** 打包时跳过的文件：本机安装时留下的校验副产物与历史 zip。 */
const skipFiles = new Set(['.DS_Store', 'manifest.sha256'])

export interface PackageArchive {
  /** 固定 `<id>-<version>.cpk`。 */
  file: string
  bytes: Uint8Array
}

/**
 * 把本机已安装的插件重新打回 `.cpk`（zip，清单在根目录）。
 * 内容是安装目录的拷贝，不含本机配置值（配置在 env/<id>.json，不在包目录里）。
 */
export function packageArchive(id: string): PackageArchive {
  const record = findRecord(String(id || '').trim())
  if (!record) throw new Error('插件未安装')
  const root = recordRoot(record)
  const manifestFile = join(root, 'manifest.yaml')
  if (!existsSync(manifestFile)) throw new Error('插件目录里没有 manifest.yaml')
  const manifest = parseManifest(readFileSync(manifestFile, 'utf8'))
  if (!existsSync(join(root, PROMPT_FILE))) throw new Error(`插件目录里缺少 ${PROMPT_FILE}`)

  const files: Record<string, Uint8Array> = {}
  let total = 0
  walk(root, '', (name, abs) => {
    const bytes = readFileSync(abs)
    total += bytes.byteLength
    if (total > maxRawBytes) throw new Error('插件内容超过 64MB')
    if (Object.keys(files).length >= maxFiles) throw new Error('插件文件过多')
    files[name] = bytes
  })

  // 导出前按安装规则再校验一遍：打出来的包必须能再装回去。
  assertPackageContent(new Map(Object.entries(files)), manifest)

  const bytes = zipSync(files, { level: 6 })
  if (bytes.byteLength > maxZipBytes) throw new Error('输出包超过 32MB')
  return { file: `${manifest.id}-${manifest.version}.cpk`, bytes }
}

/** 把打好的包写到指定目录，覆盖同名文件；返回落盘的绝对路径。 */
export function writeArchive(dir: string, archive: PackageArchive): string {
  const target = resolve(String(dir || '').trim())
  if (!existsSync(target)) throw new Error(`输出目录不存在：${target}`)
  const dest = join(target, archive.file)
  writeFileSync(dest, archive.bytes)
  return dest
}

/** 输出目录里是否已有同名包。 */
export function archiveExists(dir: string, archive: PackageArchive): boolean {
  return existsSync(join(resolve(String(dir || '').trim()), archive.file))
}

function walk(root: string, rel: string, visit: (name: string, abs: string) => void): void {
  const dir = rel ? join(root, rel) : root
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'zh')
  )) {
    const name = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name) || entry.name.startsWith('.')) continue
      walk(root, name, visit)
      continue
    }
    if (!entry.isFile()) continue
    if (skipFiles.has(entry.name) || entry.name.startsWith('.')) continue
    const ext = extname(entry.name).toLowerCase()
    if (ext === '.cpk' || ext === '.agent') continue
    visit(name, join(root, name))
  }
}
