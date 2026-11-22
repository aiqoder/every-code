import { StateEffect, StateField, type Extension } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

/**
 * 跳转后的临时行高亮：只负责「跳到了这里」的视觉反馈。
 * 行选择已改为 CodeMirror 原生文本选区，不再维护行号槽状态。
 */

const pulseEffect = StateEffect.define<number | null>()
const pulseTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>()

const pulseField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, transaction) {
    let next = set.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (!effect.is(pulseEffect)) continue
      if (effect.value == null) {
        next = Decoration.none
        continue
      }
      const doc = transaction.state.doc
      const pos = Math.max(0, Math.min(effect.value, doc.length))
      const line = doc.lineAt(pos)
      next = Decoration.set([Decoration.line({ class: 'ec-jump-line' }).range(line.from)])
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field)
})

const pulseTheme = EditorView.baseTheme({
  '.ec-jump-line': { backgroundColor: 'color-mix(in srgb, var(--ec-attention) 22%, transparent)' }
})

export function pulseExtensions(): Extension[] {
  return [pulseField, pulseTheme]
}

/** 滚到某行并闪一下高亮，用来表示「跳到了这里」。给了 toLine 时选中整段行区间。 */
export function jumpToLine(
  view: EditorView,
  lineNumber: number,
  column = 1,
  toLine?: number
): void {
  const doc = view.state.doc
  const startLine = doc.line(Math.max(1, Math.min(lineNumber, doc.lines)))
  const anchor = Math.min(startLine.to, startLine.from + Math.max(0, column - 1))
  const endLine =
    toLine != null && toLine > startLine.number ? doc.line(Math.min(toLine, doc.lines)) : null
  const head = endLine ? endLine.to : anchor
  view.dispatch({
    selection: { anchor, head },
    effects: [pulseEffect.of(anchor), EditorView.scrollIntoView(anchor, { y: 'center' })]
  })
  view.focus()
  const timer = pulseTimers.get(view)
  if (timer) clearTimeout(timer)
  pulseTimers.set(
    view,
    setTimeout(() => {
      pulseTimers.delete(view)
      view.dispatch({ effects: pulseEffect.of(null) })
    }, 1600)
  )
}
