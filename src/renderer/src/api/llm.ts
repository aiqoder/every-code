import { sdkCall } from '@/lib/sdk'
import { invalidateModelCatalog } from '@/lib/modelCatalog'

export interface LlmProvider {
  id: number
  name: string
  website: string
  apiKey: string
  openaiCompatibleBaseUrl: string
  anthropicBaseUrl: string
  editable: boolean
}

export interface ProviderPayload {
  name: string
  website: string
  apiKey: string
  openaiCompatibleBaseUrl: string
  anthropicBaseUrl: string
}

export interface LlmModel {
  id: number
  providerId: number
  providerName: string
  name: string
  attachment: boolean
  reasoning: boolean
  reasoningOptions: string[]
  temperature: boolean
  inputCapabilities: string[]
  inputContextLimit: number
  outputContextLimit: number
  inputPrice: number
  outputPrice: number
  cachePrice: number
  editable: boolean
}

export interface ModelPayload {
  providerId: number
  name: string
  attachment: boolean
  reasoning: boolean
  reasoningOptions: string[]
  temperature: boolean
  inputCapabilities: string[]
  inputContextLimit: number
  outputContextLimit: number
  inputPrice: number
  outputPrice: number
  cachePrice: number
}

/** 内置厂商预置（服务端下发）。 */
export interface LlmPresetProvider {
  key: string
  name: string
  website: string
  protocol: 'openai' | 'anthropic'
  baseUrl: string
  aliases: string[]
}

/** 内置模型能力预置，match 为模型 ID 的 glob。 */
export interface LlmPresetModel {
  providerKey: string
  match: string
  attachment: boolean
  reasoning: boolean
  reasoningOptions: string[]
  temperature: boolean
  inputCapabilities: string[]
  inputContextLimit: number
  outputContextLimit: number
}

/** 上下文窗口候选档位（服务端下发）。 */
export interface LlmPresetContextWindow {
  value: number
  label: string
}

export interface LlmPresets {
  version: number
  providers: LlmPresetProvider[]
  models: LlmPresetModel[]
  /** 思考档位 → 显示名；客户端直接渲染，不再内置映射。 */
  effortLabels: Record<string, string>
  /** 上下文窗口候选；客户端按模型上限裁剪。 */
  contextWindows: LlmPresetContextWindow[]
}

export function listLlmProviders(): Promise<LlmProvider[]> {
  return sdkCall((client) => client.models.listProviders({ all: true })).then((data) =>
    readProviders(data)
  )
}

/**
 * 写接口成功后都通知一次模型目录变更：设置弹窗改完，聊天输入框的模型下拉
 * 和定时任务的模型下拉要跟着刷新，不能等重进页面。
 */
export function createLlmProvider(payload: ProviderPayload): Promise<LlmProvider> {
  return sdkCall((client) => client.models.createProvider(payload), { method: 'write' })
    .then((data) => requireProvider(data))
    .finally(invalidateModelCatalog)
}

export function updateLlmProvider(id: number, payload: ProviderPayload): Promise<LlmProvider> {
  return sdkCall((client) => client.models.updateProvider(id, payload), {
    method: 'write'
  })
    .then((data) => requireProvider(data))
    .finally(invalidateModelCatalog)
}

export function deleteLlmProvider(id: number): Promise<void> {
  return sdkCall((client) => client.models.removeProvider(id), { method: 'write' })
    .then(() => undefined)
    .finally(invalidateModelCatalog)
}

export function listRemoteModels(providerId: number): Promise<string[]> {
  // SDK 的 remoteModels 自带 25s 超时，慢模型服务不会卡住界面。
  return sdkCall((client) => client.models.remoteModels(providerId)).then((list) =>
    readStrings(list)
  )
}

export async function listAllLlmModels(): Promise<LlmModel[]> {
  const list = await sdkCall((client) => client.models.listAll())
  return readModels(list)
}

export function createLlmModel(payload: ModelPayload): Promise<LlmModel> {
  return sdkCall((client) => client.models.create(payload), { method: 'write' })
    .then((data) => requireModel(data))
    .finally(invalidateModelCatalog)
}

export function updateLlmModel(id: number, payload: ModelPayload): Promise<LlmModel> {
  return sdkCall((client) => client.models.update(id, payload), { method: 'write' })
    .then((data) => requireModel(data))
    .finally(invalidateModelCatalog)
}

export function deleteLlmModel(id: number): Promise<void> {
  return sdkCall((client) => client.models.remove(id), { method: 'write' })
    .then(() => undefined)
    .finally(invalidateModelCatalog)
}

export function listInputCapabilities(): Promise<string[]> {
  return sdkCall((client) => client.models.inputCapabilities()).then((data) => {
    const list = readStrings(data)
    return list.length ? list : ['text', 'image', 'pdf']
  })
}

/** 拉取服务端内置厂商与模型能力预置。旧服务端无此接口时抛错，调用方回退到本地预置。 */
export function listLlmPresets(): Promise<LlmPresets> {
  return sdkCall((client) => client.models.presets()).then((data) => readPresets(data))
}

function readProviders(data: unknown): LlmProvider[] {
  const list = Array.isArray(data) ? data : readRecord(data)?.list
  if (!Array.isArray(list)) return []
  return list.flatMap((item) => {
    const provider = readProvider(item)
    return provider ? [provider] : []
  })
}

function requireProvider(data: unknown): LlmProvider {
  const provider = readProvider(data)
  if (!provider) throw new Error('供应商数据无效')
  return provider
}

function readProvider(data: unknown): LlmProvider | null {
  const row = readRecord(data)
  const id = num(row?.id)
  if (!row || !id) return null
  return {
    id,
    name: text(row.name),
    website: text(row.website),
    apiKey: text(row.apiKey),
    openaiCompatibleBaseUrl: text(row.openaiCompatibleBaseUrl),
    anthropicBaseUrl: text(row.anthropicBaseUrl),
    editable: row.editable !== false
  }
}

function readModels(data: unknown): LlmModel[] {
  if (!Array.isArray(data)) return []
  return data.flatMap((item) => {
    const model = readModel(item)
    return model ? [model] : []
  })
}

function requireModel(data: unknown): LlmModel {
  const model = readModel(data)
  if (!model) throw new Error('模型数据无效')
  return model
}

function readModel(data: unknown): LlmModel | null {
  const row = readRecord(data)
  const id = num(row?.id)
  if (!row || !id) return null
  return {
    id,
    providerId: num(row.providerId),
    providerName: text(row.providerName),
    name: text(row.name),
    attachment: row.attachment === true,
    reasoning: row.reasoning === true,
    reasoningOptions: readStrings(row.reasoningOptions),
    temperature: row.temperature === true,
    inputCapabilities: readStrings(row.inputCapabilities),
    inputContextLimit: num(row.inputContextLimit, 200000),
    outputContextLimit: num(row.outputContextLimit),
    inputPrice: num(row.inputPrice),
    outputPrice: num(row.outputPrice),
    cachePrice: num(row.cachePrice),
    editable: row.editable !== false
  }
}

function readRecord(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return data as Record<string, unknown>
}

function readPresets(data: unknown): LlmPresets {
  const body = readRecord(data)
  if (!body) throw new Error('预置数据无效')
  return {
    version: num(body.version),
    providers: Array.isArray(body.providers)
      ? body.providers.flatMap((item) => {
          const row = readRecord(item)
          const key = text(row?.key)
          if (!row || !key) return []
          const protocol = row.protocol === 'anthropic' ? 'anthropic' : 'openai'
          return [
            {
              key,
              name: text(row.name) || key,
              website: text(row.website),
              protocol: protocol as 'openai' | 'anthropic',
              baseUrl: text(row.baseUrl),
              aliases: readStrings(row.aliases)
            }
          ]
        })
      : [],
    models: Array.isArray(body.models)
      ? body.models.flatMap((item) => {
          const row = readRecord(item)
          const providerKey = text(row?.providerKey)
          const match = text(row?.match)
          if (!row || !providerKey || !match) return []
          return [
            {
              providerKey,
              match,
              attachment: row.attachment === true,
              reasoning: row.reasoning === true,
              reasoningOptions: readStrings(row.reasoningOptions),
              temperature: row.temperature === true,
              inputCapabilities: readStrings(row.inputCapabilities),
              inputContextLimit: num(row.inputContextLimit, 200000),
              outputContextLimit: num(row.outputContextLimit)
            }
          ]
        })
      : [],
    effortLabels: readLabelMap(body.effortLabels),
    contextWindows: readContextWindows(body.contextWindows)
  }
}

/** 档位显示名：只保留非空字符串值，客户端认不出的档位回退显示英文原值。 */
function readLabelMap(data: unknown): Record<string, string> {
  const row = readRecord(data)
  if (!row) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(row)) {
    const label = text(value)
    if (key.trim() && label.trim()) out[key] = label
  }
  return out
}

/** 上下文窗口候选：过滤非法项并按档位升序，保持服务端给的文案。 */
function readContextWindows(data: unknown): LlmPresetContextWindow[] {
  if (!Array.isArray(data)) return []
  return data
    .flatMap((item) => {
      const row = readRecord(item)
      const value = num(row?.value)
      const label = text(row?.label)
      if (!row || value <= 0 || !label.trim()) return []
      return [{ value, label }]
    })
    .sort((a, b) => a.value - b.value)
}

function readStrings(data: unknown): string[] {
  if (!Array.isArray(data)) return []
  return data.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function num(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}
