import { readApiBase, readApiKey } from './sessionConfig'

/**
 * 智能体的 avatar 有两种形态：
 * - 一两个字符的 emoji / 简称，直接当文字；
 * - 服务端口径的图片路径（/api/agents/<id>/avatar?v=...），要补上接口前缀和密钥。
 *
 * 图片接口沿用 api_key 查询参数鉴权，因此可以直接放进 <img src>。
 */
export function resolveAvatarUrl(avatar: string | undefined): string {
  const value = (avatar || '').trim()
  if (!value) return ''
  if (/^(https?:|data:|blob:)/i.test(value)) return value
  // 不以 / 开头的是 emoji 之类的短文本，交给 UiAvatar 当文字渲染。
  if (!value.startsWith('/')) return ''
  const base = readApiBase().replace(/\/$/, '')
  // 服务端给的是 /api/agents/...，接口前缀本身已经以 /api 结尾，去重一次。
  const path = value.startsWith('/api/') ? value.slice(4) : value
  const url = `${base}${path}`
  const key = readApiKey()
  if (!key) return url
  return `${url}${url.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(key)}`
}

/** 判断 avatar 是不是一张服务端图片，用来决定「上传图片」按钮的文案。 */
export function isImageAvatar(avatar: string | undefined): boolean {
  const value = (avatar || '').trim()
  return /^(\/|https?:|data:|blob:)/i.test(value)
}
