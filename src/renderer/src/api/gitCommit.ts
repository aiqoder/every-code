import type { GitCommitContext } from '@shared/git'
import { sdkCall } from '@/lib/sdk'

/**
 * 提交说明生成：交给后台配置的智能体处理补丁，不建会话、不留聊天记录。
 * 超时放宽到 2 分钟，长补丁的首 token 可能来得慢。
 */
export interface GitCommitMessageResult {
  message: string
  /** 实际使用的模型名，用于提示用户。 */
  model?: string
  /** 实际使用的智能体名称（后台配置的名称）。 */
  agent?: string
}

interface CommitMessagePayload {
  modelId?: number
  /** 后台配置的智能体标识，服务端用它的系统提示词。 */
  agentId?: string
  /** 本机智能体的提示词与名称：智能体只存在用户电脑上，服务端没有它的定义。 */
  localPrompt?: string
  localAgentName?: string
  branch?: string
  staged: boolean
  files: {
    path: string
    status: string
    additions: number
    deletions: number
    binary?: boolean
  }[]
  patch: string
  recent: string[]
}

export async function generateCommitMessage(
  context: GitCommitContext,
  options: { agentId: string; modelId: number; localPrompt?: string; localAgentName?: string }
): Promise<GitCommitMessageResult> {
  const base = payloadOf(context, options.agentId, {
    prompt: options.localPrompt || '',
    name: options.localAgentName || ''
  })
  try {
    return await postMessage(options.modelId > 0 ? { ...base, modelId: options.modelId } : base)
  } catch (err) {
    // 本地记住的模型可能已被删除或换成别的账号可见范围：去掉 modelId 让服务端自选。
    const text = err instanceof Error ? err.message : String(err)
    if (options.modelId > 0 && /模型不存在|无权使用/.test(text)) return await postMessage(base)
    throw err
  }
}

function payloadOf(
  context: GitCommitContext,
  agentId: string,
  local?: { prompt: string; name: string }
): CommitMessagePayload {
  return {
    agentId: agentId || undefined,
    localPrompt: local?.prompt || undefined,
    localAgentName: local?.name || undefined,
    branch: context.branch,
    staged: context.staged,
    files: context.files.map((file) => ({
      path: file.rel,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      binary: file.binary || undefined
    })),
    patch: context.patch,
    recent: context.recent
  }
}

function postMessage(payload: CommitMessagePayload): Promise<GitCommitMessageResult> {
  // SDK 的 commitMessage 自带 120s 超时，长 patch 也能跑完。
  return sdkCall((client) => client.git.commitMessage(payload), { method: 'write' })
}
