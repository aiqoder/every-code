import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { Marked } from 'marked'
import { markedHighlight } from 'marked-highlight'

const STREAM_FENCE = '```'
const HIGHLIGHT_MAX_CHARS = 8000

const marked = new Marked(
  markedHighlight({
    emptyLangClass: 'hljs',
    langPrefix: 'hljs language-',
    highlight(code, lang) {
      if (code.length > HIGHLIGHT_MAX_CHARS) return escapeHtml(code)
      const language = lang && hljs.getLanguage(lang) ? lang : 'plaintext'
      try {
        return hljs.highlight(code, { language }).value
      } catch {
        return escapeHtml(code)
      }
    }
  }),
  { gfm: true, breaks: false }
)

let linkHookReady = false

function ensureLinkHook(): void {
  if (linkHookReady) return
  linkHookReady = true
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName !== 'A') return
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  })
}

const SANITIZE = {
  USE_PROFILES: { html: true },
  ADD_TAGS: ['button', 'input'],
  ADD_ATTR: ['type', 'checked', 'disabled', 'data-md-copy', 'aria-label', 'title', 'target', 'rel']
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function closeOpenFence(src: string): string {
  const fences = src.match(/```/g)?.length ?? 0
  if (fences % 2 === 1) return `${src}\n${STREAM_FENCE}`
  return src
}

function wrapCodeBlocks(html: string): string {
  return html.replace(
    /<pre><code(?: class="([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g,
    (_match, cls: string = '', body: string) => {
      const lang = (cls.match(/language-([\w#+.-]+)/) || [])[1] || ''
      const label = lang && lang !== 'plaintext' ? escapeHtml(lang) : ''
      return `<div class="ec-md-code"><div class="ec-md-code-bar"><span class="ec-md-lang">${label}</span><button type="button" class="ec-md-copy" data-md-copy aria-label="复制" title="复制"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5.9 5.9V3.9c0-.5.4-.9.9-.9h5.3c.5 0 .9.4.9.9v5.3c0 .5-.4.9-.9.9h-2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.9 5.3h5.1c.5 0 .9.4.9.9v5.3c0 .5-.4.9-.9.9H3.9c-.5 0-.9-.4-.9-.9V6.2c0-.5.4-.9.9-.9Z" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div><pre><code class="${cls}">${body}</code></pre></div>`
    }
  )
}

function wrapTables(html: string): string {
  return html
    .replace(/<table>/g, '<div class="ec-md-table"><table>')
    .replace(/<\/table>/g, '</table></div>')
}

export function renderMarkdown(src: string, streaming = false): string {
  ensureLinkHook()
  const raw = src || ''
  try {
    if (streaming && raw.length > 16000) {
      return DOMPurify.sanitize(
        `<pre class="ec-md-fallback"><code>${escapeHtml(raw)}</code></pre>`,
        SANITIZE
      )
    }
    const source = streaming ? closeOpenFence(raw) : raw
    const parsed = marked.parse(source, { async: false }) as string
    return DOMPurify.sanitize(wrapTables(wrapCodeBlocks(parsed)), SANITIZE)
  } catch {
    return DOMPurify.sanitize(
      `<pre class="ec-md-fallback"><code>${escapeHtml(raw)}</code></pre>`,
      SANITIZE
    )
  }
}

/**
 * 已完成的正文解析结果缓存：切换会话时时间轴整段重建，不缓存的话
 * 每条历史消息都要重新走一遍 marked + highlight.js，长会话切回来会明显卡一下。
 * 只缓存非流式内容（流式每帧都在变），并限制条数与单条长度，别把内存堆起来。
 */
const CACHE_MAX_ENTRIES = 120
const CACHE_MAX_CHARS = 40000
const htmlCache = new Map<string, string>()

export function renderMarkdownCached(src: string): string {
  const raw = src || ''
  if (!raw || raw.length > CACHE_MAX_CHARS) return renderMarkdown(raw, false)
  const hit = htmlCache.get(raw)
  if (hit !== undefined) {
    // 命中后挪到队尾：简单 LRU，常用的历史消息不容易被挤掉
    htmlCache.delete(raw)
    htmlCache.set(raw, hit)
    return hit
  }
  const html = renderMarkdown(raw, false)
  htmlCache.set(raw, html)
  if (htmlCache.size > CACHE_MAX_ENTRIES) {
    const oldest = htmlCache.keys().next().value
    if (oldest !== undefined) htmlCache.delete(oldest)
  }
  return html
}
