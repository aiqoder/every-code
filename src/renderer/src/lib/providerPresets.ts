import type { LlmPresetModel } from '@/api/llm'

export type ProviderProtocol = 'openai' | 'anthropic'

export interface BuiltinProvider {
  key: string
  name: string
  website: string
  protocol: ProviderProtocol
  baseUrl: string
  /** 厂商别名，服务端下发时用于名称匹配；本地预置也有兜底别名表。 */
  aliases?: string[]
}

export type ProviderPreset = BuiltinProvider
export type ModelPreset = LlmPresetModel

/** 内置供应商（本地兜底）。接口地址不要带 /models，服务端拉取远程模型时会自己补上。 */
export const builtinModelProviders: BuiltinProvider[] = [
  {
    key: 'deepseek',
    name: 'DeepSeek',
    website: 'https://www.deepseek.com',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1'
  },
  {
    key: 'openai',
    name: 'OpenAI',
    website: 'https://platform.openai.com',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1'
  },
  {
    key: 'anthropic',
    name: 'Anthropic',
    website: 'https://www.anthropic.com',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1'
  },
  {
    key: 'gemini',
    name: 'Gemini',
    website: 'https://ai.google.dev',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai'
  },
  {
    key: 'moonshot',
    name: 'Moonshot',
    website: 'https://platform.moonshot.cn',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1'
  },
  {
    key: 'zhipu',
    name: '智谱',
    website: 'https://open.bigmodel.cn',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4'
  },
  {
    key: 'minimax',
    name: 'MiniMax',
    website: 'https://platform.minimaxi.com',
    protocol: 'openai',
    baseUrl: 'https://api.minimaxi.com/v1'
  },
  {
    key: 'qwen',
    name: '通义千问',
    website: 'https://bailian.console.aliyun.com',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  }
]

const aliases: Record<string, string[]> = {
  deepseek: ['deepseek', '深度求索'],
  openai: ['openai', 'chatgpt'],
  anthropic: ['anthropic', 'claude'],
  gemini: ['gemini', 'google', 'googleai'],
  moonshot: ['moonshot', 'kimi', '月之暗面'],
  zhipu: ['zhipu', '智谱', '智谱ai', 'glm', 'chatglm'],
  minimax: ['minimax'],
  qwen: ['qwen', '通义', '通义千问', '千问', 'tongyi', 'dashscope']
}

function norm(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '').replace(/[-_]/g, '')
}

function aliasesOf(provider: BuiltinProvider): string[] {
  return [...(provider.aliases || []), ...(aliases[provider.key] || [])]
}

/** 按名称（含别名）解析内置厂商 key。 */
export function providerPresetKey(
  name: string,
  providers: BuiltinProvider[] = builtinModelProviders
): string | undefined {
  const key = norm(name)
  if (!key) return undefined
  for (const provider of providers) {
    if (norm(provider.key) === key || norm(provider.name) === key) return provider.key
    if (aliasesOf(provider).some((alias) => norm(alias) === key)) return provider.key
  }
  // 名称里带厂商别名（如「Moonshot Kimi」），取最长命中。
  let best: string | undefined
  let bestLen = 0
  for (const provider of providers) {
    for (const alias of [provider.name, provider.key, ...aliasesOf(provider)]) {
      const nn = norm(alias)
      if (nn.length < 2) continue
      if (key.includes(nn) && nn.length > bestLen) {
        best = provider.key
        bestLen = nn.length
      }
    }
  }
  return best
}

/** 匹配内置厂商，未命中返回 undefined。 */
export function matchBuiltin(
  name: string,
  providers: BuiltinProvider[] = builtinModelProviders
): BuiltinProvider | undefined {
  const key = providerPresetKey(name, providers)
  return key ? providers.find((preset) => preset.key === key) : undefined
}

/** 按「厂商 + 模型 ID」匹配能力预置。 */
export function matchModelPreset(
  providerName: string,
  modelName: string,
  providers: BuiltinProvider[],
  presets: ModelPreset[]
): ModelPreset | undefined {
  const providerKey = providerPresetKey(providerName, providers)
  const model = modelName.trim().toLowerCase()
  if (!providerKey || !model) return undefined
  const candidates = presets
    .filter((preset) => preset.providerKey === providerKey)
    .slice()
    .sort((a, b) => specificity(b.match) - specificity(a.match))
  return candidates.find((preset) => globMatch(preset.match, model))
}

function specificity(pattern: string): number {
  let total = 0
  let prefix = 0
  let prefixDone = false
  for (const ch of pattern) {
    if (ch === '*' || ch === '?') {
      prefixDone = true
    } else {
      total++
      if (!prefixDone) prefix++
    }
  }
  return prefix * 100 + total
}

/** 支持 * 与 ? 的 glob，大小写不敏感。 */
export function globMatch(pattern: string, text: string): boolean {
  const p = pattern.trim().toLowerCase()
  const t = text.toLowerCase()
  let pi = 0
  let ti = 0
  let star = -1
  let mark = 0
  while (ti < t.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === t[ti])) {
      pi++
      ti++
    } else if (pi < p.length && p[pi] === '*') {
      star = pi
      mark = ti
      pi++
    } else if (star >= 0) {
      pi = star + 1
      mark++
      ti = mark
    } else {
      return false
    }
  }
  while (pi < p.length && p[pi] === '*') pi++
  return pi === p.length
}
