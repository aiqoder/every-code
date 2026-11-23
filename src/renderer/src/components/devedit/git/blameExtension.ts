import { Decoration, EditorView, ViewPlugin, hoverTooltip, WidgetType } from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { StateEffect } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import type { BlameLine } from '@shared/git'

/**
 * 编辑器内联 blame（对齐 GitLens）。
 *
 * 注解渲染在**行尾**，不再额外占一列 gutter —— 编辑器宽度留给代码本身。
 * 只有光标所在那一行、且编辑器处于聚焦状态时才显示注解（与 GitLens 的当前行 blame 一致），
 * 避免满屏都是浅色文字干扰阅读。数据由组件拉取后经 `setBlameLines` 注入，悬停该行注解弹出提交卡片。
 */

const byLine = new Map<number, BlameLine>()
/** 数据变化时通知各编辑器实例重建装饰。 */
const blameUpdated = StateEffect.define<number>()
let version = 0

export function blameAt(line: number): BlameLine | undefined {
  return byLine.get(line)
}

function formatRelative(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`
  return new Date(ts).toLocaleDateString()
}

/** 未提交的改动 git 会标成 `Not Committed Yet` 或全 0 提交，统一显示「未提交」。 */
function isPending(entry: BlameLine): boolean {
  return !entry.oid || entry.author === 'Not Committed Yet'
}

function labelOf(entry: BlameLine): string {
  if (isPending(entry)) return '未提交'
  const who = entry.author || 'Unknown'
  return `${who} · ${formatRelative(entry.authorTime)}`
}

class BlameWidget extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  eq(other: BlameWidget): boolean {
    return other.text === this.text
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'cm-blame-inline'
    el.textContent = this.text
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

/**
 * 只给「光标所在行 + 编辑器已聚焦」挂一枚行尾注解。
 * 用 ViewPlugin 而不是 StateField，因为聚焦状态属于视图（view.hasFocus），
 * 代码在面板里长期复用一个 view，靠 state 里的 focus 事件很容易漏掉。
 */
function currentBlame(view: EditorView): DecorationSet {
  if (!view.hasFocus) return Decoration.none
  const line = view.state.doc.lineAt(view.state.selection.main.head).number
  const entry = byLine.get(line)
  if (!entry) return Decoration.none
  return Decoration.set([
    Decoration.widget({
      widget: new BlameWidget(labelOf(entry)),
      side: 1,
      inlineOrder: true
    }).range(view.state.doc.line(line).to)
  ])
}

const blamePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    private version = -1
    constructor(view: EditorView) {
      this.decorations = currentBlame(view)
      this.version = version
    }
    update(update: ViewUpdate): void {
      if (
        !update.docChanged &&
        !update.selectionSet &&
        !update.focusChanged &&
        !update.viewportChanged &&
        this.version === version
      )
        return
      this.version = version
      this.decorations = currentBlame(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

/** 注入数据；传入 view 时立即重绘该实例。 */
export function setBlameLines(lines: BlameLine[], view?: EditorView | null): void {
  byLine.clear()
  for (const line of lines) byLine.set(line.line, line)
  version += 1
  view?.dispatch({ effects: blameUpdated.of(version) })
}

function initialOf(name: string): string {
  const ch = (name || '?').trim().charAt(0).toUpperCase()
  return ch || '?'
}

function buildCard(entry: BlameLine): HTMLElement {
  const card = document.createElement('div')
  card.className = 'cm-blame-card'

  const head = document.createElement('div')
  head.className = 'cm-blame-card-head'

  const avatar = document.createElement('div')
  avatar.className = 'cm-blame-card-avatar'
  avatar.textContent = initialOf(entry.author)

  const meta = document.createElement('div')
  meta.className = 'cm-blame-card-meta'
  const who = document.createElement('div')
  who.className = 'cm-blame-card-author'
  who.textContent = isPending(entry) ? '未提交' : entry.author || 'Unknown'
  const when = document.createElement('div')
  when.className = 'cm-blame-card-time'
  when.textContent = entry.authorTime
    ? `${formatRelative(entry.authorTime)} · ${new Date(entry.authorTime).toLocaleString()}`
    : ''
  meta.append(who, when)
  head.append(avatar, meta)

  const summary = document.createElement('div')
  summary.className = 'cm-blame-card-summary'
  summary.textContent = entry.summary || '(无提交说明)'

  const foot = document.createElement('div')
  foot.className = 'cm-blame-card-foot'
  const hash = document.createElement('code')
  hash.className = 'cm-blame-card-hash'
  hash.textContent = entry.oid ? entry.oid.slice(0, 7) : 'uncommitted'
  const copy = document.createElement('button')
  copy.className = 'cm-blame-card-copy'
  copy.textContent = '复制哈希'
  copy.addEventListener('click', () => {
    if (entry.oid) void navigator.clipboard?.writeText(entry.oid)
  })
  foot.append(hash, copy)

  card.append(head, summary, foot)
  return card
}

const blameTooltip = hoverTooltip((view, pos) => {
  const line = view.state.doc.lineAt(pos)
  const entry = byLine.get(line.number)
  if (!entry) return null
  return {
    pos,
    above: true,
    create() {
      const dom = buildCard(entry)
      return { dom }
    }
  }
})

const blameTheme = EditorView.theme({
  '.cm-blame-inline': {
    color: 'var(--ec-fg-muted)',
    fontSize: '11px',
    whiteSpace: 'nowrap',
    marginLeft: '2.5em',
    userSelect: 'none',
    cursor: 'default',
    opacity: '0.85'
  },
  '.cm-blame-card': {
    background: 'var(--ec-canvas)',
    border: '1px solid var(--ec-border-strong, var(--ec-border))',
    borderRadius: '10px',
    boxShadow: '0 8px 24px rgba(0,0,0,.25)',
    padding: '12px',
    width: '320px',
    color: 'var(--ec-fg)',
    fontSize: '12px'
  },
  '.cm-blame-card-head': { display: 'flex', gap: '10px', alignItems: 'center' },
  '.cm-blame-card-avatar': {
    width: '28px',
    height: '28px',
    borderRadius: '50%',
    background: 'var(--ec-accent)',
    color: 'var(--ec-on-accent, #fff)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontWeight: '600',
    flexShrink: '0'
  },
  '.cm-blame-card-author': { fontWeight: '600' },
  '.cm-blame-card-time': { color: 'var(--ec-fg-muted)', fontSize: '11px' },
  '.cm-blame-card-summary': { margin: '10px 0', lineHeight: '1.5' },
  '.cm-blame-card-foot': { display: 'flex', alignItems: 'center', gap: '10px' },
  '.cm-blame-card-hash': {
    background: 'var(--ec-canvas-inset)',
    borderRadius: '4px',
    padding: '2px 6px',
    fontSize: '11px'
  },
  '.cm-blame-card-copy': {
    border: '1px solid var(--ec-border)',
    background: 'transparent',
    color: 'var(--ec-fg)',
    borderRadius: '6px',
    padding: '2px 8px',
    fontSize: '11px',
    cursor: 'pointer'
  }
})

/** 注入到 CodeMirror extensions；数据变化后调 setBlameLines(lines, view) 重绘。 */
export function blameExtension(): Extension {
  return [blamePlugin, blameTooltip, blameTheme]
}
