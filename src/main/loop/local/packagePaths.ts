/**
 * 安装包在磁盘上的位置：<数据根>/packages/<包id>/<版本>/。
 *
 * 目录本身就是唯一的事实来源——没有任何注册表文件，装了什么、带没带界面、
 * 哪个版本生效，全部由目录结构和 manifest.yaml 推出来。
 *
 * 单独放一层，避免配置界面的协议处理去 import 整个安装器（会拖进依赖）。
 */

import { existsSync, readdirSync, statSync } from 'fs'
import { join, resolve, sep } from 'path'
import { dataRoot } from '../paths'

/** 所有安装包的根目录。 */
export function packagesRoot(): string {
  return resolve(dataRoot(), 'packages')
}

/** 已安装的包 id（目录名，按字母序）。 */
export function installedPackageIds(): string[] {
  try {
    return readdirSync(packagesRoot(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .filter((name) => Boolean(packageDir(name)))
      .sort()
  } catch {
    return []
  }
}

/** 某个包已落盘的版本目录（按版本号从新到旧）。 */
export function packageVersions(id: string): string[] {
  const base = resolve(packagesRoot(), safeId(id))
  if (!isUnder(base, packagesRoot()) || !existsSync(base)) return []
  let names: string[]
  try {
    names = readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .filter((name) => existsSync(join(base, name, 'manifest.yaml')))
  } catch {
    return []
  }
  return names.sort((a, b) => compareVersion(b, a))
}

/** 生效的包目录（最高版本）；没装返回空串。 */
export function packageDir(id: string): string {
  const version = packageVersions(id)[0]
  return version ? resolve(packagesRoot(), safeId(id), version) : ''
}

/** 包自带配置界面的目录；没装或没带界面时返回空串。 */
export function packageUiDir(id: string): string {
  const dir = packageDir(id)
  if (!dir) return ''
  const ui = join(dir, 'ui')
  return existsSync(join(ui, 'index.html')) ? ui : ''
}

/** 包目录内某个文件/子目录的绝对路径；包没装时返回空串。 */
export function packageFile(id: string, ...names: string[]): string {
  const dir = packageDir(id)
  return dir ? resolve(dir, ...names) : ''
}

/** 一个路径属于哪个包；不在 packages 下返回空串。 */
export function packageIdOfPath(file: string): string {
  const target = resolve(file)
  if (!isUnder(target, packagesRoot())) return ''
  const rest = target.slice(packagesRoot().length + sep.length).split(sep)
  return rest.length >= 2 ? rest[0] : ''
}

/** 路径是否落在安装包目录内（工具执行时用来放行包内脚本）。 */
export function isInsidePackages(file: string): boolean {
  return isUnder(resolve(file), packagesRoot())
}

function safeId(id: string): string {
  const value = String(id || '').trim()
  if (!value || value.includes('/') || value.includes('\\') || value.startsWith('.')) {
    throw new Error(`安装包标识无效：${id}`)
  }
  return value
}

/** 版本号比较：按点分数字，纯数字段优先；相等时退回字典序。 */
export function compareVersion(a: string, b: string): number {
  const left = a.split(/[.\-_+]/)
  const right = b.split(/[.\-_+]/)
  const size = Math.max(left.length, right.length)
  for (let index = 0; index < size; index += 1) {
    const x = left[index] ?? '0'
    const y = right[index] ?? '0'
    const nx = Number(x)
    const ny = Number(y)
    const bothNumber = Number.isFinite(nx) && Number.isFinite(ny) && x !== '' && y !== ''
    if (bothNumber) {
      if (nx !== ny) return nx - ny
      continue
    }
    const text = x.localeCompare(y)
    if (text !== 0) return text
  }
  return 0
}

/** 目录的创建/更新时间；读不到时退回当前时间。 */
export function dirTime(dir: string): { createdAt: string; modifiedAt: string } {
  try {
    const info = statSync(dir)
    const created = info.birthtimeMs > 0 ? info.birthtime : info.mtime
    return { createdAt: created.toISOString(), modifiedAt: info.mtime.toISOString() }
  } catch {
    const now = new Date().toISOString()
    return { createdAt: now, modifiedAt: now }
  }
}

function isUnder(file: string, root: string): boolean {
  const normalize = (value: string): string =>
    process.platform === 'win32' ? value.toLowerCase() : value
  const target = normalize(file)
  const base = normalize(root)
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
}
