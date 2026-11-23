import {
  listLibrarySkills,
  listLibraryTools,
  type LibrarySkill,
  type LibraryTool
} from '@/api/library'
import { listMcpServers } from '@/api/mcp'
import { isPackageEntry, originOf } from './components/library/rules'

/**
 * 侧栏「工具库 / 技能库 / MCP 服务」的条目数。
 *
 * 面板是 v-if 挂载的，只有点进去才加载列表，所以侧栏数字不能依赖面板回报，
 * 必须在这里按各面板同一套口径预先查询：
 * - 工具库：排除管理员全局、「服务端预定义」与插件包条目，与 LibraryToolsPanel 的 ownTools 一致；
 * - 技能库：排除管理员全局与插件包条目，与 LibrarySkillsPanel 的 ownSkills 一致；
 * - MCP 服务：当前客户端注册的 Server 总数，与 McpPanel 的 servers 一致。
 */

export interface LibraryCounts {
  tools: number
  skills: number
  mcp: number
}

export function countOwnTools(list: LibraryTool[]): number {
  return list.filter(
    (item) => !item.isGlobal && originOf(item) !== 'predefined' && !isPackageEntry(item)
  ).length
}

export function countOwnSkills(list: LibrarySkill[]): number {
  return list.filter((item) => !item.isGlobal && !isPackageEntry(item)).length
}

/**
 * 并行查询三个库的条目数。
 * 单个接口失败时保留 fallback（通常是上一次的已显示值），避免把数字误刷成 0。
 */
export async function fetchLibraryCounts(fallback: LibraryCounts): Promise<LibraryCounts> {
  const [tools, skills, mcp] = await Promise.allSettled([
    listLibraryTools(),
    listLibrarySkills(),
    listMcpServers()
  ])
  return {
    tools: tools.status === 'fulfilled' ? countOwnTools(tools.value) : fallback.tools,
    skills: skills.status === 'fulfilled' ? countOwnSkills(skills.value) : fallback.skills,
    mcp: mcp.status === 'fulfilled' ? mcp.value.length : fallback.mcp
  }
}
