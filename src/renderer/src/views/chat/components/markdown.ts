import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { Marked, type MarkedExtension } from 'marked'
import { markedHighlight } from 'marked-highlight'
import { COPY_ICON_SVG } from '@/components/icons/markup'

const STREAM_FENCE = '```'
const HIGHLIGHT_MAX_CHARS = 8000

function createMarked(breaks: boolean): Marked {
  const instance = new Marked(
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
    { gfm: true, breaks }
  )
  instance.use(autolinkExtension())
  return instance
}

/**
 * 自动链接的终止符：空白、<，以及中文标点。
 *
 * marked 自带的 GFM 自动链接只认空白和 ASCII 标点，「已打开 https://a.com/。」这种句子会把
 * 「。」甚至后面的整句中文一起吞进 href。中文正文里 URL 后面通常不加空格，所以这里显式截断。
 */
const URL_STOP = '\\s<，。；：！？、【】《》「」『』“”‘’（）'
const URL_START_RE = new RegExp(`^https?:\\/\\/[^${URL_STOP}]*`, 'i')
/** 结尾这些标点属于句子，不属于网址。 */
const URL_TRAILING_RE = /[.,;:!?。，、；：！？…·”’）】》」』\]]$/

function trimUrlTail(raw: string): string {
  let url = raw
  while (url) {
    const last = url[url.length - 1]
    if (URL_TRAILING_RE.test(last)) {
      url = url.slice(0, -1)
      continue
    }
    // 只有落单的右括号才剥掉：wiki 那种 /Foo_(bar) 里的括号是网址的一部分
    if (last === ')') {
      const open = (url.match(/\(/g) || []).length
      const close = (url.match(/\)/g) || []).length
      if (close <= open) break
      url = url.slice(0, -1)
      continue
    }
    break
  }
  return url
}

function autolinkExtension(): MarkedExtension {
  // 覆盖内置 url tokenizer，不再另起扩展：MarkedExtension 没有 name/level 字段。
  return {
    tokenizer: {
      url(src: string) {
        const match = URL_START_RE.exec(src)
        if (!match) return
        const url = trimUrlTail(match[0])
        if (!url || url.length <= 'https://'.length) return
        return {
          type: 'link',
          raw: url,
          href: url,
          title: null,
          text: url,
          tokens: [{ type: 'text', raw: url, text: url }]
        }
      }
    }
  }
}

const marked = createMarked(false)
/** 子代理的原始终端输出：单个换行就代表换行，不能按 Markdown 的软换行合并成一段。 */
const markedBreaks = createMarked(true)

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
      return `<div class="ec-md-code"><div class="ec-md-code-bar"><span class="ec-md-lang">${label}</span><button type="button" class="ec-md-copy" data-md-copy aria-label="复制" title="复制">${COPY_ICON_SVG}</button></div><pre><code class="${cls}">${body}</code></pre></div>`
    }
  )
}

function wrapTables(html: string): string {
  return html
    .replace(/<table>/g, '<div class="ec-md-table"><table>')
    .replace(/<\/table>/g, '</table></div>')
}

export function renderMarkdown(src: string, streaming = false, breaks = false): string {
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
    const parser = breaks ? markedBreaks : marked
    const parsed = parser.parse(source, { async: false }) as string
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

export function renderMarkdownCached(src: string, breaks = false): string {
  const raw = src || ''
  if (!raw || raw.length > CACHE_MAX_CHARS) return renderMarkdown(raw, false, breaks)
  const key = breaks ? `b\u0000${raw}` : raw
  const hit = htmlCache.get(key)
  if (hit !== undefined) {
    // 命中后挪到队尾：简单 LRU，常用的历史消息不容易被挤掉
    htmlCache.delete(key)
    htmlCache.set(key, hit)
    return hit
  }
  const html = renderMarkdown(raw, false, breaks)
  htmlCache.set(key, html)
  if (htmlCache.size > CACHE_MAX_ENTRIES) {
    const oldest = htmlCache.keys().next().value
    if (oldest !== undefined) htmlCache.delete(oldest)
  }
  return html
}
