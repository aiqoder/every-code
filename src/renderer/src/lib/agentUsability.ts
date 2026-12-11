/**
 * 判断服务端下发的智能体能不能在这台机器上跑。
 *
 * 技能是绑定机器的：websocket 协议的技能 folder 是本机绝对路径，换台电脑就失效。
 * 所以「能用」= 它绑定的技能目录在本机都存在；别台电脑装出来的智能体自然被挡掉。
 *
 * 纯函数，不依赖 Vue 与 window，方便 node --experimental-strip-types 直接回归
 * （见 tests/agent-usability.test.mjs）。
 */

export interface UsabilitySkill {
  protocol?: string
  folder?: string
}

export interface UsabilityAgent {
  skills?: UsabilitySkill[]
}

/** 只有客户端本地执行的 websocket 技能带本机路径；server/http 技能在哪台机器都能跑。 */
function needsLocalFolder(skill: UsabilitySkill): boolean {
  if (skill.protocol !== 'websocket') return false
  return Boolean((skill.folder ?? '').trim())
}

/** 智能体上所有带本机路径的技能目录。 */
export function agentSkillFolders(agent: UsabilityAgent): string[] {
  const seen = new Set<string>()
  for (const skill of agent.skills ?? []) {
    if (!needsLocalFolder(skill)) continue
    const folder = (skill.folder ?? '').trim()
    if (folder) seen.add(folder)
  }
  return [...seen]
}

/**
 * 所有技能目录都能在本机找到才算可用。没有技能、或技能全在服务端的智能体
 * 不依赖本机文件，视为可用。
 */
export function agentRunnableHere(
  agent: UsabilityAgent,
  folderExists: (path: string) => boolean
): boolean {
  return agentSkillFolders(agent).every((folder) => folderExists(folder))
}
