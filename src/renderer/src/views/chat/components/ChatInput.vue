<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorState, Prec, type Extension, type Range, type Text } from '@codemirror/state'
import type { EditorLineRef } from '@shared/editor'
import {
  Decoration,
  EditorView,
  drawSelection,
  highlightSpecialChars,
  keymap,
  placeholder as placeholderExt,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { REF_RE, parseLineRef, refLabel, skillRe } from '../messageChips'

/**
 * 聊天输入框：CodeMirror 6 作为「纯文本 + 装饰层」编辑器。
 *
 * 不用 contenteditable：那会把选区、IME、撤销、粘贴都变成自研状态机。
 * 这里文档仍是普通字符串，技能和代码引用只是 Decoration.mark，
 * 所以富文本观感和纯文本可靠性可以同时拿到。
 */
const props = withDefaults(
  defineProps<{
    modelValue: string
    placeholder?: string
    rows?: number
    disabled?: boolean
    skillNames?: string[]
  }>(),
  {
    placeholder: '',
    rows: 2,
    disabled: false,
    skillNames: () => []
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  keydown: [event: KeyboardEvent]
  input: [value: string, caret: number]
  caret: [caret: number]
  /** 点击了输入框里的代码引用，外层负责跳到编辑器对应位置 */
  'open-ref': [ref: EditorLineRef]
  focus: []
  blur: []
}>()

const host = ref<HTMLDivElement | null>(null)
let view: EditorView | null = null

/**
 * 技能胶囊和引用一样是整体 widget：文字被遮住，光标进不去、没法局部改字，
 * 只剩「× 删除」。样式为金黄色，与普通代码引用胶囊区分。
 */
class SkillWidget extends WidgetType {
  constructor(readonly token: string) {
    super()
  }

  eq(other: SkillWidget): boolean {
    return other.token === this.token
  }

  ignoreEvent(): boolean {
    return false
  }

  toDOM(): HTMLElement {
    const chip = document.createElement('span')
    chip.className = 'cm-chat-skill-chip'
    chip.dataset.ecSkill = this.token
    chip.title = '技能'

    const remove = document.createElement('span')
    remove.className = 'cm-chat-skill-chip-remove'
    remove.textContent = '×'
    remove.title = '删除这个技能'
    chip.appendChild(remove)

    const label = document.createElement('span')
    label.className = 'cm-chat-skill-chip-label'
    label.textContent = this.token
    chip.appendChild(label)
    return chip
  }
}

function skillDecoration(token: string): Decoration {
  return Decoration.replace({ widget: new SkillWidget(token) })
}

/**
 * 引用做成一个整体小卡片（replace 装饰 + widget）：
 * 文字本身被 widget 遮住，光标进不去、也没法局部改字，只剩「点开」和「× 删除」。
 */
class RefWidget extends WidgetType {
  constructor(readonly token: string) {
    super()
  }

  eq(other: RefWidget): boolean {
    return other.token === this.token
  }

  /** 返回 false，让 mousedown 继续走编辑器的自定义手柄，由我们判断打开/删除。 */
  ignoreEvent(): boolean {
    return false
  }

  toDOM(): HTMLElement {
    const chip = document.createElement('span')
    chip.className = 'cm-chat-ref'
    chip.dataset.ecRef = this.token
    chip.title = `在编辑器中打开 ${this.token}`

    const remove = document.createElement('span')
    remove.className = 'cm-chat-ref-remove'
    remove.textContent = '×'
    remove.title = '删除这段引用'
    chip.appendChild(remove)

    const label = document.createElement('span')
    label.className = 'cm-chat-ref-label'
    label.textContent = refLabel(this.token)
    chip.appendChild(label)
    return chip
  }
}

function refDecoration(token: string): Decoration {
  return Decoration.replace({ widget: new RefWidget(token) })
}

/** 只扫描视口内的文本，长对话输入也不会全量正则。 */
function buildDecorations(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = []

  const re = skillRe(props.skillNames)

  for (const { from, to } of view.visibleRanges) {
    const text = view.state.sliceDoc(from, to)
    if (re) {
      re.lastIndex = 0
      for (const match of text.matchAll(re)) {
        const prefix = match[1]?.length || 0
        const start = from + (match.index || 0) + prefix
        const end = start + match[0].length - prefix
        ranges.push(skillDecoration(match[0].slice(prefix)).range(start, end))
      }
    }
    REF_RE.lastIndex = 0
    for (const match of text.matchAll(REF_RE)) {
      const prefix = match[1]?.length || 0
      const token = match[2] || ''
      if (!parseLineRef(token)) continue
      const start = from + (match.index || 0) + prefix
      const end = start + token.length
      ranges.push(refDecoration(token).range(start, end))
    }
  }
  return Decoration.set(ranges, true)
}

/** 胶囊集合的指纹：只比较「哪些胶囊、各自什么内容」，用来判断能不能原地映射装饰。 */
function chipSignature(doc: Text): string {
  return collectChips(doc)
    .map((span) => `${span.kind}:${span.token}`)
    .join('\u0001')
}

/** 整篇内容被一次性替换（比如回填草稿、清空输入框），装饰没法映射，必须重建。 */
function wholeDocReplace(update: ViewUpdate): boolean {
  const before = update.startState.doc.length
  let hit = false
  update.changes.iterChanges((fromA, toA) => {
    if (fromA === 0 && toA === before) hit = true
  })
  return hit
}

const tokenPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    signature: string
    constructor(v: EditorView) {
      this.decorations = buildDecorations(v)
      this.signature = chipSignature(v.state.doc)
    }
    update(update: ViewUpdate): void {
      // 输入法组合期间：拼音字母是临时内容，紧贴引用时会让 token 判成无效，
      // 这时重算装饰会把胶囊闪回原始路径（还没选词就已经变了）。
      // 组合中的插入都在光标处、不会动到胶囊本体，直接按位置映射、保持原样，选词落字后再重算。
      if (update.view.composing) {
        if (update.docChanged) this.decorations = this.decorations.map(update.changes)
        return
      }
      const signature = chipSignature(update.state.doc)
      // 胶囊增删改：只能重算
      if (signature !== this.signature) {
        this.decorations = buildDecorations(update.view)
        this.signature = signature
        return
      }
      // 只是别处敲字、胶囊位置变了：按位置映射，DOM 节点原地不动
      if (update.docChanged && !wholeDocReplace(update)) {
        this.decorations = this.decorations.map(update.changes)
        if (!update.viewportChanged) return
      }
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildDecorations(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

const inputTheme = EditorView.theme({
  '&': {
    background: 'transparent',
    color: 'var(--text)',
    fontSize: 'var(--ec-text-body)'
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'inherit',
    lineHeight: '1.6'
  },
  '.cm-content': {
    padding: '8px 2px 4px',
    minHeight: '44px'
  },
  /* drawSelection() 会隐藏原生光标、用自己的 .cm-cursor 绘制；
     不启用 darkTheme facet 时它默认是黑色，暗色主题下会看不见。 */
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--text-dim)' },
  '.cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--ec-accent) 24%, transparent) !important'
  },
  '&.cm-focused': { outline: 'none' }
})

const markTheme = EditorView.baseTheme({
  '.cm-chat-skill': {
    padding: '1px 6px',
    borderRadius: '999px',
    backgroundColor: 'color-mix(in srgb, var(--ec-accent) 13%, transparent)',
    color: 'var(--ec-accent)',
    fontWeight: '600'
  },
  '.cm-chat-ref': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    padding: '1px 7px 1px 3px',
    borderRadius: '999px',
    backgroundColor: 'color-mix(in srgb, var(--ec-accent) 12%, transparent)',
    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--ec-accent) 32%, transparent)',
    color: 'var(--ec-accent)',
    fontSize: '0.92em',
    lineHeight: '1.5',
    verticalAlign: 'baseline',
    cursor: 'pointer',
    userSelect: 'none'
  },
  '.cm-chat-ref:hover': {
    backgroundColor: 'color-mix(in srgb, var(--ec-accent) 20%, transparent)'
  },
  '.cm-chat-ref-remove': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '13px',
    height: '13px',
    borderRadius: '50%',
    fontSize: '11px',
    lineHeight: '1',
    color: 'var(--ec-accent)',
    opacity: '0.7',
    cursor: 'pointer'
  },
  '.cm-chat-ref-remove:hover': {
    backgroundColor: 'color-mix(in srgb, var(--ec-danger) 18%, transparent)',
    color: 'var(--ec-danger)',
    opacity: '1'
  },
  '.cm-chat-ref-label': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis'
  },
  /* 技能胶囊：结构和引用一致，颜色为金黄色 */
  '.cm-chat-skill-chip': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    padding: '1px 7px 1px 3px',
    borderRadius: '999px',
    backgroundColor: 'color-mix(in srgb, #d4a017 14%, transparent)',
    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, #d4a017 38%, transparent)',
    color: '#d4a017',
    fontSize: '0.92em',
    lineHeight: '1.5',
    verticalAlign: 'baseline',
    cursor: 'default',
    userSelect: 'none',
    fontWeight: '600'
  },
  '.cm-chat-skill-chip:hover': {
    backgroundColor: 'color-mix(in srgb, #d4a017 20%, transparent)'
  },
  '.cm-chat-skill-chip-remove': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '13px',
    height: '13px',
    borderRadius: '50%',
    fontSize: '11px',
    lineHeight: '1',
    color: '#d4a017',
    opacity: '0.7',
    cursor: 'pointer'
  },
  '.cm-chat-skill-chip-remove:hover': {
    backgroundColor: 'color-mix(in srgb, var(--ec-danger) 18%, transparent)',
    color: 'var(--ec-danger)',
    opacity: '1'
  },
  '.cm-chat-skill-chip-label': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis'
  }
})

interface ChipSpan {
  from: number
  to: number
  token: string
}

type AnyChip = ChipSpan & { kind: 'ref' | 'skill' }

/** 收集引用 + 技能胶囊：两者都是「只能整体删除」的原子 token。 */
function collectChips(doc: Text): AnyChip[] {
  const text = doc.toString()
  const spans: AnyChip[] = []
  REF_RE.lastIndex = 0
  for (const match of text.matchAll(REF_RE)) {
    const token = match[2] || ''
    if (!parseLineRef(token)) continue
    const from = (match.index || 0) + (match[1]?.length || 0)
    spans.push({ from, to: from + token.length, token, kind: 'ref' })
  }
  const re = skillRe(props.skillNames)
  if (re) {
    re.lastIndex = 0
    for (const match of text.matchAll(re)) {
      const prefix = match[1]?.length || 0
      const token = match[0].slice(prefix)
      const from = (match.index || 0) + prefix
      spans.push({ from, to: from + token.length, token, kind: 'skill' })
    }
  }
  return spans.sort((a, b) => a.from - b.from)
}

/**
 * 引用和技能胶囊都是一个整体，只能「删除」，不能改字。
 * 三个扩展配合：
 * - atomicRanges：方向键、光标落点跳过整段，不会停在胶囊里；
 * - changeFilter：挡住任何局部改动，只允许整段删除 / 整体替换；
 * - Backspace/Delete：贴着胶囊按删除键时一次删掉整段，而不是删掉一个字符。
 */
const refAtomic = EditorView.atomicRanges.of((view) =>
  Decoration.set(
    collectChips(view.state.doc).map((span) => Decoration.mark({}).range(span.from, span.to)),
    true
  )
)

const refEditGuard = EditorState.changeFilter.of((tr) => {
  if (tr.changes.empty) return true
  const refs = collectChips(tr.startState.doc)
  if (refs.length === 0) return true
  let allowed = true
  tr.changes.iterChanges((fromA, toA) => {
    if (!allowed) return
    for (const ref of refs) {
      // 不相交：正常编辑；整段被覆盖：允许删除或整体替换
      if (toA <= ref.from || fromA >= ref.to) continue
      if (fromA <= ref.from && toA >= ref.to) continue
      allowed = false
      return
    }
  })
  return allowed
})

/** 删掉整段胶囊（引用或技能）；× 按钮和键盘删除共用同一套位置扫描。 */
function removeChip(view: EditorView, chip: AnyChip): boolean {
  const span = collectChips(view.state.doc).find(
    (item) => item.token === chip.token && item.kind === chip.kind
  )
  if (!span) return false
  view.dispatch({
    changes: { from: span.from, to: span.to },
    selection: { anchor: span.from },
    userEvent: 'delete'
  })
  return true
}

/** 光标紧贴胶囊（或在胶囊内部）时，删除键删掉整段胶囊。 */
function deleteChip(view: EditorView, dir: -1 | 1): boolean {
  const selection = view.state.selection.main
  if (!selection.empty) return false
  const pos = selection.head
  const chip = collectChips(view.state.doc).find((span) =>
    dir < 0
      ? pos === span.to || (pos > span.from && pos < span.to)
      : pos === span.from || (pos > span.from && pos < span.to)
  )
  return chip ? removeChip(view, chip) : false
}

const refDeleteKeys = Prec.highest(
  keymap.of([
    { key: 'Backspace', run: (view) => deleteChip(view, -1) },
    { key: 'Delete', run: (view) => deleteChip(view, 1) }
  ])
)

/** 会被当成路径字符的输入：紧贴引用时补空格，避免和引用连成一段、破坏 `路径:行号` 的边界识别。 */
const PATH_CHAR_RE = /[A-Za-z0-9_@.~/\\-]/

const refSpacing = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to || !text || view.compositionStarted) return false
  const refs = collectChips(view.state.doc)
  const afterRef = refs.some((span) => span.to === from)
  const beforeRef = refs.some((span) => span.from === to)
  if (!afterRef && !beforeRef) return false
  const head = PATH_CHAR_RE.test(text[0])
  const tail = PATH_CHAR_RE.test(text[text.length - 1])
  // 中文、标点本身就是分隔符，只有路径字符才需要补空格
  const prefix = afterRef && head ? ' ' : ''
  const suffix = beforeRef && tail ? ' ' : ''
  if (!prefix && !suffix) return false
  const inserted = prefix + text + suffix
  view.dispatch({
    changes: { from, to, insert: inserted },
    selection: { anchor: from + inserted.length },
    userEvent: 'input.type'
  })
  return true
})

function tokenExtensions(): Extension {
  return [tokenPlugin, markTheme]
}

const editorAttributes = EditorView.contentAttributes.of({
  'aria-label': '消息输入框',
  spellcheck: 'false'
})

/**
 * 输入法组合状态。
 * 中文输入法里回车常被用来「确认候选词」，这次回车不能触发发送，也不能插入换行。
 * Safari 等浏览器会先发 compositionend、再补发这次回车的 keydown，所以额外记一个结束时间。
 */
let composing = false
let compositionEndedAt = 0
/** compositionend 之后这段时间内的回车，视为确认候选词的残留按键。 */
const IME_ENTER_GUARD = 50

/**
 * 键盘事件先交给外层（ChatComposer）决定语义，再落回 CodeMirror 的默认 keymap。
 * 用 Prec.highest 保证一定先于 CodeMirror 的 Enter 换行命令执行。
 */
function keyboardExtensions(): Extension {
  return Prec.highest(
    EditorView.domEventHandlers({
      compositionstart() {
        composing = true
      },
      compositionend() {
        composing = false
        compositionEndedAt = Date.now()
      },
      keydown(event) {
        // 组合中的回车是确认候选词：不拦默认行为，交给输入法，也不通知外层。
        if (event.isComposing || event.keyCode === 229) return false
        // 组合刚结束就到达的回车（Safari 补发）：吞掉，不发送也不换行。
        if (
          event.key === 'Enter' &&
          (composing || Date.now() - compositionEndedAt < IME_ENTER_GUARD) &&
          !event.metaKey &&
          !event.ctrlKey
        ) {
          event.preventDefault()
          return true
        }
        emit('keydown', event)
        return event.defaultPrevented
      },
      mousedown(event, view) {
        if (event.shiftKey) return false
        const target = event.target
        if (!(target instanceof Element)) return false
        // 技能胶囊：点 × 删掉整段；其余位置不响应（技能没有跳转目标）
        const skillChip = target.closest('.cm-chat-skill-chip') as HTMLElement | null
        if (skillChip) {
          event.preventDefault()
          if (!target.closest('.cm-chat-skill-chip-remove')) return true
          const token = skillChip.dataset.ecSkill || ''
          const span = collectChips(view.state.doc).find(
            (item) => item.kind === 'skill' && item.token === token
          )
          return span ? removeChip(view, span) : true
        }
        const chip = target.closest('.cm-chat-ref')
        const token = (chip as HTMLElement | null)?.dataset.ecRef
        if (!chip || !token) return false
        event.preventDefault()
        // 点 × 删掉整段引用；点卡片其余位置跳编辑器
        if (target.closest('.cm-chat-ref-remove')) {
          const span = collectChips(view.state.doc).find(
            (item) => item.kind === 'ref' && item.token === token
          )
          return span ? removeChip(view, span) : true
        }
        const ref = parseLineRef(token)
        if (!ref) return false
        emit('open-ref', ref)
        return true
      },
      focus(_event, view) {
        emit('caret', view.state.selection.main.head)
        emit('focus')
      },
      blur() {
        emit('blur')
      }
    })
  )
}

function extensions(): Extension[] {
  return [
    history(),
    drawSelection(),
    highlightSpecialChars(),
    EditorView.lineWrapping,
    editorAttributes,
    inputTheme,
    tokenExtensions(),
    placeholderExt(props.placeholder),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    refAtomic,
    refEditGuard,
    refDeleteKeys,
    refSpacing,
    keyboardExtensions(),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const value = update.state.doc.toString()
        emit('update:modelValue', value)
        emit('input', value, update.state.selection.main.head)
      }
      if (update.docChanged || update.selectionSet) {
        emit('caret', update.state.selection.main.head)
      }
    })
  ]
}

function create(): void {
  if (view || !host.value) return
  view = new EditorView({
    state: EditorState.create({ doc: props.modelValue, extensions: extensions() }),
    parent: host.value
  })
}

function setValue(value: string, caret = value.length): void {
  if (!view) return
  const current = view.state.doc.toString()
  const pos = Math.max(0, Math.min(caret, value.length))
  if (current !== value) {
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: { anchor: pos },
      scrollIntoView: true
    })
    return
  }
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
}

/** 插到当前光标；输入框没聚焦时追加到末尾。 */
function insertText(value: string): void {
  if (!view || !value) return
  const selection = view.state.selection.main
  const doc = view.state.doc
  const from = view.hasFocus ? selection.from : doc.length
  const to = view.hasFocus ? selection.to : doc.length
  // 引用要和相邻路径字符隔开，否则 `路径:行号` 的边界识别会失效、标签不出现。
  const before = from > 0 ? doc.sliceString(from - 1, from) : ''
  const after = to < doc.length ? doc.sliceString(to, to + 1) : ''
  const prefix = before && PATH_CHAR_RE.test(before) ? ' ' : ''
  const suffix = after && PATH_CHAR_RE.test(after) ? ' ' : ''
  const inserted = prefix + value + suffix
  view.dispatch({
    changes: { from, to, insert: inserted },
    selection: { anchor: from + inserted.length },
    scrollIntoView: true
  })
}

function focusAt(pos?: number): void {
  if (!view) return
  view.focus()
  if (pos != null) {
    view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) } })
  }
}

watch(
  () => props.modelValue,
  (value) => {
    if (!view) return
    if (view.state.doc.toString() !== value) setValue(value, view.state.selection.main.head)
  }
)

onMounted(create)
onBeforeUnmount(() => {
  view?.destroy()
  view = null
})

defineExpose({ setValue, insertText, focusAt })
</script>

<template>
  <div
    ref="host"
    class="chat-input"
    :class="{ disabled }"
    :style="{ minHeight: `${rows * 1.6}em` }"
  />
</template>

<style scoped>
.chat-input {
  width: 100%;
  color: var(--text);
  font-family: inherit;
  font-size: var(--ec-text-body);
}
.chat-input :deep(.cm-editor) {
  max-height: 220px;
  background: transparent;
}
.chat-input :deep(.cm-scroller) {
  max-height: 220px;
  overflow-y: auto;
}
.chat-input :deep(.cm-chat-skill) {
  white-space: nowrap;
}
.chat-input :deep(.cm-chat-skill-chip) {
  white-space: nowrap;
}
.chat-input :deep(.cm-chat-ref) {
  white-space: nowrap;
}
.chat-input.disabled {
  opacity: 0.55;
  pointer-events: none;
}
</style>
