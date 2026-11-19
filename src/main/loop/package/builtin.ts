import { createRequire } from 'module'
import { existsSync, readFileSync, readdirSync, statSync } from 'fs'
import { join, resolve } from 'path'
import { parseManifest, type Manifest } from './manifest'

/**
 * 随软件打包的内置智能体。
 *
 * 包源放在仓库的 resources/builtin-agents/<id>/，格式与用户安装的 .agent 完全一致：
 * manifest.yaml + prompt.md + skills/ + tools/。打包后由 electron-builder 的
 * asarUnpack: resources/** 解到 app.asar.unpacked/resources/builtin-agents/，
 * 这样技能脚本和工具模块仍是真实文件，能 spawn 也能 require。
 *
 * 内置包不写索引、不占用户安装目录，版本随软件升级；用户不能卸载或覆盖。
 * 用户配置值仍按包编号存到 ~/.every-code/env/<id>.json，与普通包一致。
 */

export interface BuiltinPackage {
  id: string
  root: string
  manifest: Manifest
}

const builtinDirName = 'builtin-agents'
const localRequire = createRequire(import.meta.url)

let cache: { dir: string; entries: BuiltinPackage[] } | null = null

/** resources/builtin-agents 目录。开发时是仓库里的 resources，打包后优先读解包目录。 */
export function builtinAgentsRoot(): string {
  const list = candidates()
  return list.find((dir) => existsSync(dir)) || list[0]
}

/** 当前软件自带的内置包。目录不存在时返回空列表。 */
export function builtinPackages(): BuiltinPackage[] {
  const dir = builtinAgentsRoot()
  if (cache?.dir === dir) return cache.entries
  const entries: BuiltinPackage[] = []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    // 不缓存失败结果：开发时目录可能是启动后才创建的
    return entries
  }
  for (const name of names.sort((a, b) => a.localeCompare(b, 'zh'))) {
    if (name.startsWith('.')) continue
    const root = resolve(dir, name)
    try {
      if (!statSync(root).isDirectory()) continue
      const manifest = parseManifest(readFileSync(join(root, 'manifest.yaml'), 'utf8'))
      entries.push({ id: manifest.id, root, manifest })
    } catch {
      // 单个内置包损坏时跳过，不影响其它包
    }
  }
  cache = { dir, entries }
  return entries
}

export function findBuiltinPackage(id: string): BuiltinPackage | undefined {
  return builtinPackages().find((item) => item.id === id)
}

function candidates(): string[] {
  const list: string[] = []
  const resourcesPath = process.resourcesPath
  if (resourcesPath) {
    // electron-builder 按 asarUnpack 解出的真实文件
    list.push(join(resourcesPath, 'app.asar.unpacked', 'resources', builtinDirName))
    list.push(join(resourcesPath, 'resources', builtinDirName))
  }
  list.push(join(appPath(), 'resources', builtinDirName))
  list.push(join(process.cwd(), 'resources', builtinDirName))
  return list
}

/** 开发时是项目根目录，打包后是 app.asar。 */
function appPath(): string {
  try {
    const electron = localRequire('electron') as { app?: { getAppPath?: () => string } }
    const path = electron.app?.getAppPath?.()
    if (path) return path
  } catch {
    // 单测或非 Electron 环境
  }
  return process.cwd()
}
