import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join, resolve } from 'path'
import { localDataDirName } from '../channel'

const readmeName = 'README.txt'

const toolsReadme = `自定义工具只支持 .js 文件，一个文件定义一个工具，使用 CommonJS。

把文件直接放在这个目录下。子目录、.ts 和其他后缀都不会加载。

module.exports = {
  name: 'echo',
  description: '回显文本',
  parameters: [
    { name: 'text', type: 'string', description: '要回显的内容', required: true }
  ],
  async run(args, ctx) {
    // ctx.workspace 当前工作目录
    // ctx.env 本机登录态（EVERY_API_BASE / EVERY_API_KEY / EVERY_CLIENT_ID）
    // ctx.agentId 本次调用的智能体编号
    return String(args.text ?? '')
  }
}

name 以小写字母开头，只含小写字母、数字和下划线。
parameters.type 只能是 string、number、integer、boolean。
run 返回字符串，超时 150 秒。可以 require Node 内置模块，不能依赖额外 npm 包。

工具写好后到「能力中心 - 工具」点同步，才会出现在服务端工具库并可绑定给智能体。
`

const skillsReadme = `技能放在这个目录下，一个技能一个子目录，根目录必须有 SKILL.md。

<技能目录>/
├─ SKILL.md        # 文件头的 name / description 会展示在能力中心
└─ ...             # 技能自己的脚本和资源

技能写好后到「能力中心 - 技能」点同步，才会出现在服务端技能库并可绑定给智能体。
`

const mcpReadme = `MCP Server 一个配置文件：<slug>.json，slug 就是文件名（不含 .json）。

{
  "name": "filesystem",
  "description": "读写本机文件",
  "transport": "stdio",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-filesystem"],
  "env": {},
  "url": "",
  "headers": {},
  "enabled": true,
  "tools": []
}

transport 支持 stdio / http / sse；tools 为空表示全部工具。
配置写好后到「能力中心 - 连接器」点同步，才会出现在服务端并可绑定给智能体。
`

/** 本机数据根目录。测试可设置 EVERYCODE_HOME；开发版与正式版各用各的目录。 */
export function dataRoot(): string {
  const override = (process.env.EVERYCODE_HOME || '').trim()
  if (override) return resolve(override)
  return join(homedir(), localDataDirName())
}

function ensureDir(dir: string, note: string): string {
  const fresh = !existsSync(dir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, readmeName)
  if (fresh || !existsSync(file)) writeFileSync(file, note, 'utf8')
  return dir
}

/** 用户自定义工具目录：<数据根>/tools。 */
export function toolsDir(): string {
  return ensureDir(join(dataRoot(), 'tools'), toolsReadme)
}

/** 用户技能目录：<数据根>/skills。 */
export function skillsDir(): string {
  return ensureDir(join(dataRoot(), 'skills'), skillsReadme)
}

/** 本机 MCP 配置目录：<数据根>/mcp。 */
export function mcpDir(): string {
  return ensureDir(join(dataRoot(), 'mcp'), mcpReadme)
}

/** 旧版能力中心目录，仅用于一次性复制迁移。 */
export function legacyCapabilitiesDir(): string {
  return join(dataRoot(), 'capabilities')
}

/**
 * 自动更新下载与暂存目录：<数据根>/updates。
 * 不放系统缓存目录，是因为这里同时承载「安装包」和「已解包待替换的 .app」，
 * 用户卸载/清理系统缓存时不该把正在等待安装的更新一起清掉；
 * 下载完、用户尚未确认的那份也在这里，应用下次启动时可以直接续上。
 */
export function updatesDir(): string {
  return join(dataRoot(), 'updates')
}
