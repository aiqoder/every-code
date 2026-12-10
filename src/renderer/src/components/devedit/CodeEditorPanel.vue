<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChevronRightLineIcon from '@/components/icons/ChevronRightLineIcon.vue'
import CodeIcon from '@/components/icons/CodeIcon.vue'
import FolderArrowRightIcon from '@/components/icons/FolderArrowRightIcon.vue'
import FolderLineIcon from '@/components/icons/FolderLineIcon.vue'
import PlusLineIcon from '@/components/icons/PlusLineIcon.vue'
import PanelRightIcon from '@/components/icons/PanelRightIcon.vue'
import RefreshCwIcon from '@/components/icons/RefreshCwIcon.vue'
import SaveIcon from '@/components/icons/SaveIcon.vue'
import SearchLineIcon from '@/components/icons/SearchLineIcon.vue'
import XLineIcon from '@/components/icons/XLineIcon.vue'
import { EditorView, basicSetup } from 'codemirror'
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { oneDark } from '@codemirror/theme-one-dark'
import type {
  EditorContextBlock,
  EditorDirEntry,
  EditorFileKind,
  EditorOpenTarget,
  EditorSymbolDef
} from '@shared/editor'
import { useMessage } from '@/components/ui/feedback'
import { useThemeStore } from '@/stores/themeStore'
import { fileService } from '@/lib/fileService'
import { gitService } from '@/lib/gitService'
import { jumpToLine, pulseExtensions } from '@/lib/editorPulse'
import { blameExtension, setBlameLines } from './git/blameExtension'
import {
  loadEditorSession,
  normalizeRel,
  saveEditorSession,
  type EditorSessionSnapshot
} from '@/lib/editorSession'
import type { GitFileStatus, GitStatusResult } from '@shared/git'
import PreviewPane from './PreviewPane.vue'
import FileQuickOpen from './FileQuickOpen.vue'
import FileIcon from './FileIcon.vue'

/**
 * 代码编辑器面板：文件树 + 多标签 + CodeMirror 6。
 *
 * 文件访问统一经 lib/fileService：文本读写走 IPC，预览字节走 ecfile:// 协议。
 * 选中文本后，选区上方浮出「添加到对话」，按 `相对路径:起止行` 送出。
 */
const props = withDefaults(
  defineProps<{
    dir: string
    /** 顶栏搜索条是否展开（输入框在 DevOverlay 里，结果面板在这里） */
    searchOpen: boolean
    searchQuery: string
    searchMode: 'file' | 'content'
    /** 文件树放左边还是右边；详情面板里用 right，贴着整个面板的右缘 */
    treeSide?: 'left' | 'right'
    /** 是否显示文件树；窄面板可以先藏起来，用面包屑上的按钮再展开 */
    showTree?: boolean
  }>(),
  { treeSide: 'left', showTree: true }
)

const emit = defineEmits<{
  /** 选中的代码段，交给 ChatView 合并进输入框 */
  'add-context': [blocks: EditorContextBlock[]]
  /** 快捷键请求打开顶栏搜索；'close' 表示结果面板要求收起 */
  search: [mode: 'file' | 'content' | 'close']
  /** 搜索面板选中一条结果 */
  'quick-open': [rel: string, line?: number]
}>()

const message = useMessage()
const theme = useThemeStore()

interface Tab {
  rel: string
  name: string
  content: string
  original: string
  dirty: boolean
  /** ok：可编辑文本；preview：媒体/二进制，交给 PreviewPane；error：读不了 */
  status: 'ok' | 'preview' | 'error'
  kind: EditorFileKind
  mime?: string
  size: number
  error?: string
  /** ok 时的显示模式：编辑 or 预览（Markdown 默认预览） */
  view: 'edit' | 'preview'
}

const tabs = ref<Tab[]>([])
const activeRel = ref('')
const rootEntries = ref<EditorDirEntry[]>([])
const children = ref<Record<string, EditorDirEntry[]>>({})
const expanded = ref<Set<string>>(new Set())
const treeLoading = ref(false)
const saving = ref(false)
const token = ref('')
/** 当前文本选区（行号闭区间）；空选区为 null。 */
const selectionRange = ref<{ from: number; to: number } | null>(null)
const selectionPos = ref({ left: 8, top: 8 })
/** 文件树右键菜单：浏览器坐标 + 目标条目。 */
const treeMenu = ref<{ x: number; y: number; entry: EditorDirEntry } | null>(null)

const rootEl = ref<HTMLDivElement | null>(null)
const treeEl = ref<HTMLDivElement | null>(null)
const tabStripEl = ref<HTMLDivElement | null>(null)
const editorEl = ref<HTMLDivElement | null>(null)
let view: EditorView | null = null
let switching = false
/** 正在恢复上次会话：这期间打开文件/展开目录不要反过来改写记忆。 */
let restoring = false
/** 当前这份展开/标签状态属于哪个目录；切工作区时靠它把旧状态写回旧目录。 */
let sessionDir = props.dir
const langComp = new Compartment()
const themeComp = new Compartment()

const activeTab = computed(() => tabs.value.find((t) => t.rel === activeRel.value) || null)
const previewing = computed(() => {
  const tab = activeTab.value
  if (!tab) return false
  return tab.status === 'preview' || (tab.status === 'ok' && tab.view === 'preview')
})
const canEditText = computed(
  () => !!activeTab.value && activeTab.value.status === 'ok' && activeTab.value.kind === 'text'
)
const selectionLabel = computed(() => {
  if (!activeTab.value || !selectionRange.value) return ''
  return `${activeTab.value.rel}:${selectionRange.value.from}-${selectionRange.value.to}`
})

const quickRef = ref<InstanceType<typeof FileQuickOpen> | null>(null)
const candidates = ref<EditorSymbolDef[]>([])
const candidateOpen = ref(false)

/** 文件树扁平行：展开的目录递归插入子行。 */
interface Row {
  entry: EditorDirEntry
  depth: number
}
const flatRows = computed<Row[]>(() => {
  const rows: Row[] = []
  const walk = (entries: EditorDirEntry[], depth: number): void => {
    for (const entry of entries) {
      rows.push({ entry, depth })
      if (entry.dir && expanded.value.has(entry.rel)) {
        walk(children.value[entry.rel] || [], depth + 1)
      }
    }
  }
  walk(rootEntries.value, 0)
  return rows
})

/** 文件树搜索框就在树顶：点一下交给外层弹搜索面板（⌘P 文件 / ⌘⇧F 内容）。 */
const treeVisible = ref(props.showTree)
watch(
  () => props.showTree,
  (value) => {
    treeVisible.value = value
  }
)

/** 面包屑：当前文件按目录拆段；没有文件时显示工作区名。 */
const activeSegments = computed(() => {
  const rel = activeTab.value?.rel || ''
  if (!rel) return [] as string[]
  return rel.split('/').filter(Boolean)
})

/** 「在文件夹中打开」：有当前文件就定位它，没有就打开整个工作目录。 */
async function openActiveInFolder(): Promise<void> {
  if (!props.dir) return
  const result = await window.api.editor.openInFolder(props.dir, activeRel.value)
  if (!result.ok) message.error(result.error || '打开文件夹失败')
}

/** 收起/展开文件树。窄面板不再自动把详情面板拉宽，宽度完全由用户自己拖。 */
function toggleTree(): void {
  treeVisible.value = !treeVisible.value
}

/**
 * git 不认的路径（相对工作目录）：被 .gitignore 命中的目录/文件。
 * 文件树里统一灰显，作为「这个文件不会进提交」的视觉提示。
 */
const gitStatus = ref<GitStatusResult | null>(null)
const ignoredPaths = ref<string[]>([])

const ignoredRels = computed(() => {
  const set = new Set<string>()
  for (const rel of ignoredPaths.value) {
    const norm = normalizeRel(rel)
    if (norm) set.add(norm)
  }
  return set
})

/** 自身被忽略，或位于某个被忽略目录内。 */
function isIgnored(rel: string): boolean {
  const norm = normalizeRel(rel)
  if (ignoredRels.value.has(norm)) return true
  const parts = norm.split('/')
  for (let i = parts.length - 1; i > 0; i -= 1) {
    if (ignoredRels.value.has(parts.slice(0, i).join('/'))) return true
  }
  return false
}

/** 文件树上要区分的四种 git 状态。目录取子项里优先级最高的那个。 */
type GitMark = 'conflict' | 'deleted' | 'modified' | 'added'

/** 冲突 > 删除 > 修改 > 新增；同一个目录里多个子项取最重的一种。 */
const GIT_MARK_ORDER: Record<GitMark, number> = {
  added: 1,
  modified: 2,
  deleted: 3,
  conflict: 4
}

const GIT_MARK_CLASS: Record<GitMark, string> = {
  added: 'text-[var(--ec-success)]',
  modified: 'text-[var(--ec-attention)]',
  deleted: 'text-[var(--ec-danger)]',
  conflict: 'text-[var(--ec-danger)]'
}

/** porcelain 状态码 → 文件树颜色语义。 */
function markOf(file: GitFileStatus): GitMark {
  if (file.conflict || file.kind === 'U') return 'conflict'
  if (file.kind === 'D') return 'deleted'
  if (file.kind === 'A' || file.kind === '?') return 'added'
  return 'modified'
}

/**
 * rel → 状态标记，文件本身和它的所有祖先目录都会带上。
 * 目录按子项聚合，所以只改一个文件，外层文件夹也跟着变色。
 */
const gitMarks = computed<Map<string, GitMark>>(() => {
  const marks = new Map<string, GitMark>()
  const prefer = (key: string, mark: GitMark): void => {
    if (!key) return
    const prev = marks.get(key)
    if (!prev || GIT_MARK_ORDER[mark] > GIT_MARK_ORDER[prev]) marks.set(key, mark)
  }
  for (const file of [
    ...(gitStatus.value?.conflicted || []),
    ...(gitStatus.value?.unstaged || []),
    ...(gitStatus.value?.staged || [])
  ]) {
    const rel = normalizeRel(file.rel)
    if (!rel) continue
    const mark = markOf(file)
    prefer(rel, mark)
    const parts = rel.split('/')
    for (let i = parts.length - 1; i > 0; i -= 1) prefer(parts.slice(0, i).join('/'), mark)
  }
  return marks
})

/** 行的文字颜色：选中底色 + git 状态色；被忽略的条目继续灰显。 */
function rowClass(rel: string): string {
  const classes: string[] = []
  const selected = activeRel.value === rel
  if (selected) classes.push('bg-[color-mix(in_srgb,var(--ec-accent)_14%,transparent)]')
  const mark = gitMarks.value.get(normalizeRel(rel))
  if (mark) classes.push(GIT_MARK_CLASS[mark])
  else if (isIgnored(rel)) classes.push('text-[var(--ec-fg-muted)] opacity-55')
  else classes.push(selected ? 'text-[var(--ec-accent)]' : 'text-[var(--ec-fg)]')
  return classes.join(' ')
}

let statusBusy = false

async function refreshGitStatus(): Promise<void> {
  if (!props.dir || statusBusy) return
  statusBusy = true
  try {
    const [status, ignored] = await Promise.all([
      gitService.status(props.dir),
      gitService.ignored(props.dir)
    ])
    gitStatus.value = status
    ignoredPaths.value = ignored.paths
  } finally {
    statusBusy = false
  }
}

let statusTimer: ReturnType<typeof setInterval> | null = null

/** 编辑器面板是否真的在屏幕上（浮窗切到 Git 时 v-show 会藏起来）。 */
function isVisible(): boolean {
  return !!rootEl.value && rootEl.value.offsetParent !== null
}

/** 外部改动（命令行提交、切分支）也要跟上，5 秒和 Git 面板同频。 */
function startStatusPolling(): void {
  stopStatusPolling()
  statusTimer = setInterval(() => {
    if (document.hidden || !isVisible()) return
    void refreshGitStatus()
  }, 5000)
}

function stopStatusPolling(): void {
  if (statusTimer) clearInterval(statusTimer)
  statusTimer = null
}

/** 窗口重新获得焦点：git 状态和文件树各刷一次，新文件/新改动立刻可见。 */
function onWindowFocus(): void {
  if (!props.dir || !isVisible()) return
  void refreshGitStatus()
  void refreshTree()
}

function ecTheme(): Extension {
  return EditorView.theme({
    '&': {
      backgroundColor: 'var(--ec-canvas-subtle)',
      color: 'var(--ec-fg)',
      fontSize: '13px',
      height: '100%'
    },
    '.cm-content': { fontFamily: 'Menlo, Consolas, "Courier New", monospace' },
    '.cm-gutters': {
      backgroundColor: 'var(--ec-canvas)',
      color: 'var(--ec-fg-muted)',
      borderRight: '1px solid var(--ec-border)'
    },
    '.cm-activeLine': { backgroundColor: 'var(--ec-canvas-inset)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--ec-canvas-inset)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ec-fg)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: 'color-mix(in srgb, var(--ec-accent) 28%, transparent) !important'
    },
    '.cm-scroller': { overflow: 'auto' }
  })
}

function themeExtensions(): Extension[] {
  return theme.isDark ? [oneDark, ecTheme()] : [ecTheme()]
}

/** 取位置处的词（字母/数字/_/$），够 ⌘click 与 F12 用。 */
function wordAt(lineText: string, offset: number): string {
  const isWord = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch)
  if (!lineText || offset < 0 || offset > lineText.length) return ''
  let start = offset
  while (start > 0 && isWord(lineText[start - 1])) start -= 1
  let end = offset
  while (end < lineText.length && isWord(lineText[end])) end += 1
  return lineText.slice(start, end)
}

async function lookupDefinition(word: string, line: number): Promise<void> {
  const tab = activeTab.value
  if (!tab || !word) return
  const result = await fileService.definition(props.dir, tab.rel, word, line)
  if (!result.ok) {
    message.info(result.error || `没找到「${word}」的定义`)
    return
  }
  if (result.rel && result.line) {
    await openFile(result.rel, { line: result.line, column: result.col || 1 })
    return
  }
  if (result.candidates && result.candidates.length > 0) {
    candidates.value = result.candidates
    candidateOpen.value = true
    return
  }
  message.info(`没找到「${word}」的定义`)
}

/** CodeMirror 自带面板（查找 / 替换 / 跳行、右键菜单等）的文案，全部译成中文。 */
const ZH_PHRASES: Record<string, string> = {
  Find: '查找',
  Replace: '替换为',
  next: '下一个',
  previous: '上一个',
  all: '全部选中',
  'match case': '区分大小写',
  regexp: '正则表达式',
  'by word': '全词匹配',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'Go to line': '跳到指定行',
  go: '跳转',
  'on line': '位于第',
  'replaced $ matches': '已替换 $ 处',
  'replaced match on line $': '已替换第 $ 行的匹配'
  // 面板上的 ⟳ / 折叠等图标按钮没有文字，不需要翻译。
}

function buildExtensions(): Extension[] {
  return [
    basicSetup,
    EditorState.phrases.of(ZH_PHRASES),
    pulseExtensions(),
    blameExtension(),
    themeComp.of(themeExtensions()),
    langComp.of([]),
    Prec.high(
      keymap.of([
        {
          key: 'Mod-s',
          run: () => {
            void save()
            return true
          }
        },
        {
          key: 'F12',
          run: (target) => {
            const head = target.state.selection.main.head
            const line = target.state.doc.lineAt(head)
            const word = wordAt(line.text, head - line.from)
            if (!word) return false
            void lookupDefinition(word, line.number)
            return true
          }
        }
      ])
    ),
    EditorView.domEventHandlers({
      mousedown(event, target) {
        if (!(event.metaKey || event.ctrlKey)) return false
        const pos = target.posAtCoords({ x: event.clientX, y: event.clientY })
        if (pos == null) return false
        const line = target.state.doc.lineAt(pos)
        const word = wordAt(line.text, pos - line.from)
        if (!word) return false
        event.preventDefault()
        void lookupDefinition(word, line.number)
        return true
      }
    }),
    EditorView.updateListener.of((update) => {
      if (update.selectionSet || update.docChanged || update.geometryChanged) {
        syncSelection(update.state)
      }
      if (switching || !update.docChanged) return
      const tab = activeTab.value
      if (!tab || tab.status !== 'ok') return
      tab.content = update.state.doc.toString()
      tab.dirty = tab.content !== tab.original
    })
  ]
}

function ensureView(): void {
  if (view || !editorEl.value) return
  view = new EditorView({
    state: EditorState.create({ doc: '', extensions: buildExtensions() }),
    parent: editorEl.value
  })
  view.scrollDOM.addEventListener('scroll', positionSelectionButton, { passive: true })
}

/** 文本选区变化：记录行号，并把浮动按钮挪到选区上方。 */
function syncSelection(state: EditorState): void {
  const selection = state.selection.main
  if (selection.empty) {
    selectionRange.value = null
    return
  }
  const doc = state.doc
  const from = doc.lineAt(selection.from).number
  const to = doc.lineAt(Math.max(selection.from, selection.to - 1)).number
  selectionRange.value = { from, to }
  void nextTick(positionSelectionButton)
}

function positionSelectionButton(): void {
  const box = editorEl.value
  const current = view
  if (!box || !current) return
  const selection = current.state.selection.main
  if (selection.empty) return
  const coords = current.coordsAtPos(selection.from)
  if (!coords) return
  const rect = box.getBoundingClientRect()
  const width = 106
  const left = Math.min(Math.max(coords.left - rect.left, 8), Math.max(8, rect.width - width - 8))
  const top = Math.max(6, coords.top - rect.top - 36)
  selectionPos.value = { left, top }
}

async function loadLanguage(name: string): Promise<void> {
  if (!view) return
  const desc = LanguageDescription.matchFilename(languages, name)
  if (!desc) {
    view.dispatch({ effects: langComp.reconfigure([]) })
    return
  }
  try {
    const support = await desc.load()
    // 异步回来时可能已切走，只对当前文件生效
    if (activeTab.value?.name === name) {
      view.dispatch({ effects: langComp.reconfigure(support) })
    }
  } catch {
    view.dispatch({ effects: langComp.reconfigure([]) })
  }
}

/** 语言名写进代码围栏：优先语言包名字，认不出留空。 */
function languageOf(name: string): string {
  const desc = LanguageDescription.matchFilename(languages, name)
  return desc ? desc.name.toLowerCase() : ''
}

let blameTimer: ReturnType<typeof setTimeout> | null = null

/** 拉取当前文件逐行 blame，注入编辑器注解；文件切换后过期作废。 */
async function refreshBlame(rel: string): Promise<void> {
  if (activeRel.value !== rel) return
  const res = await gitService.blame(props.dir, rel)
  if (activeRel.value !== rel) return
  setBlameLines(res.tracked ? res.lines : [], view)
}

function scheduleBlame(rel: string): void {
  if (blameTimer) clearTimeout(blameTimer)
  blameTimer = setTimeout(() => void refreshBlame(rel), 150)
}

function switchTo(tab: Tab): void {
  activeRel.value = tab.rel
  ensureView()
  if (!view) return
  switching = true
  view.setState(
    EditorState.create({
      doc: tab.status === 'ok' ? tab.content : '',
      extensions: buildExtensions()
    })
  )
  switching = false
  syncSelection(view.state)
  if (tab.status === 'ok') {
    void loadLanguage(tab.name)
    scheduleBlame(tab.rel)
  } else {
    setBlameLines([], view)
  }
}

function makeErrorTab(rel: string, name: string, error: string): Tab {
  return {
    rel,
    name,
    content: '',
    original: '',
    dirty: false,
    status: 'error',
    kind: 'text',
    size: 0,
    error,
    view: 'edit'
  }
}

async function openFile(rel: string, target?: string | EditorOpenTarget): Promise<void> {
  const existing = tabs.value.find((t) => t.rel === rel)
  if (existing) {
    switchTo(existing)
    await applyTarget(existing, target)
    return
  }
  const name = rel.split('/').pop() || rel
  const stat = await fileService.stat(props.dir, rel)
  let tab: Tab
  if (!stat.ok) {
    tab = makeErrorTab(rel, name, stat.error || '读取失败')
  } else if (stat.kind !== 'text' && stat.kind !== 'markdown') {
    tab = {
      rel,
      name,
      content: '',
      original: '',
      dirty: false,
      status: 'preview',
      kind: stat.kind || 'binary',
      mime: stat.mime,
      size: stat.size || 0,
      view: 'preview'
    }
  } else {
    const res = await fileService.readText(props.dir, rel)
    if (!res.ok) {
      tab = makeErrorTab(rel, name, res.error || '读取失败')
    } else if (res.tooLarge) {
      tab = makeErrorTab(
        rel,
        name,
        `文件超过 2MB（${((res.size || 0) / 1024 / 1024).toFixed(1)}MB），为避免卡顿不加载`
      )
    } else if (res.binary) {
      tab = {
        rel,
        name,
        content: '',
        original: '',
        dirty: false,
        status: 'preview',
        kind: 'binary',
        mime: 'application/octet-stream',
        size: res.size || 0,
        view: 'preview'
      }
    } else {
      const content = res.content || ''
      tab = {
        rel,
        name,
        content,
        original: content,
        dirty: false,
        status: 'ok',
        kind: stat.kind === 'markdown' ? 'markdown' : 'text',
        mime: stat.mime,
        size: res.size || 0,
        view: stat.kind === 'markdown' ? 'preview' : 'edit'
      }
    }
  }
  tabs.value.push(tab)
  switchTo(tab)
  await applyTarget(tab, target)
}

async function applyTarget(tab: Tab, target?: string | EditorOpenTarget): Promise<void> {
  if (!target) return
  if (typeof target === 'string') {
    await locateSymbol(target)
    return
  }
  if (tab.status !== 'ok' || !view) return
  if (tab.view === 'preview') {
    tab.view = 'edit'
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  jumpToLine(view, target.line || 1, target.column || 1, target.toLine)
}

/** 定位符号：先查工程符号索引，查不到再退回本文件字符串搜索。 */
async function locateSymbol(symbol: string): Promise<void> {
  const tab = activeTab.value
  if (!tab || tab.status !== 'ok' || !view) return
  const needle = symbol.includes('.') ? symbol.split('.').pop() || symbol : symbol
  const result = await fileService.definition(props.dir, tab.rel, needle, 1)
  if (result.ok && result.rel && result.line) {
    await openFile(result.rel, { line: result.line, column: result.col || 1 })
    return
  }
  if (result.ok && result.candidates && result.candidates.length > 0) {
    // 同名多处定义：弹候选，别默默落到「本文件字符串搜索」跳错位置
    candidates.value = result.candidates
    candidateOpen.value = true
    return
  }
  const idx = tab.content.indexOf(needle)
  if (idx < 0) {
    message.info(`文件里没找到「${needle}」，已打开文件`)
    return
  }
  view.dispatch({
    selection: { anchor: idx, head: idx + needle.length },
    scrollIntoView: true
  })
  view.focus()
}

/** 「添加到对话」：只认当前文本选区，按整行范围送出。 */
function addSelectionToChat(): void {
  const tab = activeTab.value
  if (!tab || tab.status !== 'ok' || !view) {
    message.info('先打开一个文本文件')
    return
  }
  const selection = view.state.selection.main
  if (selection.empty) {
    message.info('先选中要送出的代码')
    return
  }
  const doc = view.state.doc
  const fromLine = doc.lineAt(selection.from).number
  const toLine = doc.lineAt(Math.max(selection.from, selection.to - 1)).number
  // 选区可能停在半行，送整行保证 `文件:起止行` 与内容严格对应。
  const fromPos = doc.line(fromLine).from
  const toPos = doc.line(toLine).to
  const block: EditorContextBlock = {
    rel: tab.rel,
    name: tab.name,
    language: languageOf(tab.name),
    from: fromLine,
    to: toLine,
    text: doc.sliceString(fromPos, toPos),
    dirty: tab.dirty
  }
  emit('add-context', [block])
  view.dispatch({ selection: { anchor: selection.to }, scrollIntoView: true })
  view.focus()
  message.success(`已添加 ${tab.rel}:${fromLine}-${toLine}`)
}

async function save(): Promise<void> {
  const tab = activeTab.value
  if (!tab || tab.status !== 'ok' || saving.value) return
  saving.value = true
  try {
    const res = await fileService.save(props.dir, tab.rel, tab.content)
    if (res.ok) {
      tab.original = tab.content
      tab.dirty = false
      tab.size = res.size || tab.size
      message.success(`已保存 ${tab.name}`)
      // 保存后这个文件就从「干净」变成「已修改」，文件树颜色跟着变
      void refreshGitStatus()
    } else {
      message.error(res.error || '保存失败')
    }
  } catch (err) {
    message.error(String(err))
  } finally {
    saving.value = false
  }
}

function closeTab(rel: string): void {
  const index = tabs.value.findIndex((t) => t.rel === rel)
  if (index < 0) return
  const tab = tabs.value[index]
  if (tab.dirty && !window.confirm(`「${tab.name}」有未保存的修改，确定关闭？`)) return
  tabs.value.splice(index, 1)
  if (activeRel.value !== rel) return
  const next = tabs.value[Math.min(index, tabs.value.length - 1)]
  if (next) {
    switchTo(next)
    return
  }
  activeRel.value = ''
  selectionRange.value = null
  setBlameLines([], view)
  if (view) {
    switching = true
    view.setState(EditorState.create({ doc: '', extensions: buildExtensions() }))
    switching = false
  }
}

async function loadDir(rel: string, silent = false): Promise<EditorDirEntry[]> {
  try {
    return await fileService.listDir(props.dir, rel)
  } catch (err) {
    if (!silent) message.error(String(err))
    return []
  }
}

async function toggleDir(entry: EditorDirEntry): Promise<void> {
  if (expanded.value.has(entry.rel)) {
    const next = new Set(expanded.value)
    next.delete(entry.rel)
    expanded.value = next
    schedulePersist()
    return
  }
  if (!children.value[entry.rel]) {
    children.value = { ...children.value, [entry.rel]: await loadDir(entry.rel) }
  }
  expanded.value = new Set(expanded.value).add(entry.rel)
  schedulePersist()
}

function onRowClick(row: Row): void {
  if (row.entry.dir) void toggleDir(row.entry)
  else void openFile(row.entry.rel)
}

function closeTreeMenu(): void {
  treeMenu.value = null
}

function onRowContextMenu(row: Row, event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()
  const width = 224
  const height = 132
  treeMenu.value = {
    x: Math.min(event.clientX, window.innerWidth - width - 8),
    y: Math.min(event.clientY, window.innerHeight - height - 8),
    entry: row.entry
  }
}

/** 工作目录 + rel；Windows 下把 / 转成 \，与资源管理器一致。 */
function absolutePathOf(rel: string): string {
  const sep = props.dir.includes('\\') ? '\\' : '/'
  return `${props.dir.replace(/[\\/]+$/, '')}${sep}${rel.split('/').join(sep)}`
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    // 非安全上下文或权限被拒时退回 textarea
  }
  const area = document.createElement('textarea')
  area.value = value
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.left = '-9999px'
  document.body.appendChild(area)
  area.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(area)
  return ok
}

async function copyTreePath(kind: 'rel' | 'abs'): Promise<void> {
  const menu = treeMenu.value
  if (!menu) return
  const value = kind === 'rel' ? menu.entry.rel : absolutePathOf(menu.entry.rel)
  const ok = await copyText(value)
  closeTreeMenu()
  if (ok) message.success(kind === 'rel' ? '已复制相对路径' : '已复制绝对路径')
  else message.error('复制失败，请检查剪贴板权限')
}

/** 在 Finder / 资源管理器中定位当前条目。文件会打开所在目录并选中。 */
async function openTreeInFolder(): Promise<void> {
  const menu = treeMenu.value
  if (!menu) return
  const result = await window.api.editor.openInFolder(props.dir, menu.entry.rel)
  closeTreeMenu()
  if (!result.ok) message.error(result.error || '打开文件夹失败')
}

/**
 * 让左栏树对准当前文件：逐级加载并展开祖先目录，再把行滚进可视区。
 * 打开文件、切标签都会走到这里，保证「焦点在哪个文件，树就打开到哪个文件」。
 */
async function revealTreeFile(rel: string): Promise<void> {
  if (!rel || !props.dir) return
  if (!rootEntries.value.length) await refreshTree()
  const parts = rel.split('/')
  const dirs: string[] = []
  let acc = ''
  for (let i = 0; i < parts.length - 1; i += 1) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i]
    dirs.push(acc)
  }
  for (const dir of dirs) {
    if (!children.value[dir]) {
      children.value = { ...children.value, [dir]: await loadDir(dir) }
    }
  }
  if (activeRel.value !== rel) return
  const next = new Set(expanded.value)
  for (const dir of dirs) next.add(dir)
  expanded.value = next
  await nextTick()
  if (activeRel.value !== rel) return
  const box = treeEl.value
  const row = box?.querySelector<HTMLElement>(`[data-rel="${CSS.escape(rel)}"]`)
  if (!box || !row) return
  const boxRect = box.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  if (rowRect.top >= boxRect.top && rowRect.bottom <= boxRect.bottom) return
  box.scrollTop += rowRect.top - boxRect.top - box.clientHeight / 2 + rowRect.height / 2
}

/** 重新读根目录和已展开的目录；目录被删掉时自动收起，正常展开的层级保持不变。 */
async function refreshTree(): Promise<void> {
  if (!props.dir) return
  treeLoading.value = true
  try {
    rootEntries.value = await loadDir('')
    const open = Array.from(expanded.value)
    if (!open.length) {
      children.value = {}
      return
    }
    const loaded: Record<string, EditorDirEntry[]> = {}
    const stillOpen: string[] = []
    for (const dir of open) {
      try {
        loaded[dir] = await fileService.listDir(props.dir, dir)
        stillOpen.push(dir)
      } catch {
        // 目录已不存在：丢掉这条展开记录
      }
    }
    children.value = loaded
    expanded.value = new Set(stillOpen)
  } finally {
    treeLoading.value = false
  }
}

/** 恢复上次的展开节点：只加载确实存在的目录，过期记录直接丢弃。 */
async function restoreExpanded(dirs: string[]): Promise<void> {
  const loaded: Record<string, EditorDirEntry[]> = {}
  const stillOpen: string[] = []
  for (const dir of dirs) {
    if (!dir) continue
    try {
      loaded[dir] = await fileService.listDir(props.dir, dir)
      stillOpen.push(dir)
    } catch {
      // 目录已不存在
    }
  }
  children.value = { ...children.value, ...loaded }
  expanded.value = new Set(stillOpen)
}

/** 恢复上次的标签和选中文件；内容按磁盘最新版本加载，不恢复未保存草稿。 */
async function restoreTabs(snapshot: EditorSessionSnapshot): Promise<void> {
  restoring = true
  try {
    for (const rel of snapshot.tabs) {
      if (!rel || tabs.value.some((tab) => tab.rel === rel)) continue
      const stat = await fileService.stat(props.dir, rel)
      if (!stat.ok) continue
      await openFile(rel)
    }
    const target = tabs.value.find((tab) => tab.rel === snapshot.activeRel)
    if (target) {
      switchTo(target)
    } else if (snapshot.activeRel) {
      const stat = await fileService.stat(props.dir, snapshot.activeRel)
      if (stat.ok) await openFile(snapshot.activeRel)
    }
  } finally {
    restoring = false
  }
}

/** 打开编辑器 / 切工作目录：先铺根目录，再把上次的展开、标签、选中文件找回来。 */
async function bootTree(): Promise<void> {
  await refreshTree()
  const snapshot = loadEditorSession(props.dir)
  if (!snapshot) return
  await restoreExpanded(snapshot.expanded)
  await restoreTabs(snapshot)
  if (activeRel.value) void revealTreeFile(activeRel.value)
}

let persistTimer: ReturnType<typeof setTimeout> | null = null

/** 展开、标签、选中文件变化后 250ms 落盘，避免连续操作时反复写。 */
function schedulePersist(): void {
  if (!sessionDir || restoring) return
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistNow()
  }, 250)
}

function persistNow(): void {
  if (!sessionDir) return
  saveEditorSession(sessionDir, {
    expanded: Array.from(expanded.value),
    tabs: tabs.value.map((tab) => tab.rel),
    activeRel: activeRel.value
  })
}

function hasDirty(): boolean {
  return tabs.value.some((t) => t.dirty)
}

function onGlobalKey(event: KeyboardEvent): void {
  if (event.key === 'Escape' && treeMenu.value) {
    // 先关菜单，别让外层的「Esc 收起编辑器」同时触发
    event.preventDefault()
    closeTreeMenu()
    return
  }
  // 浮窗被 v-show 隐藏时不抢全局快捷键
  if (!rootEl.value || rootEl.value.offsetParent === null) return
  if (!(event.metaKey || event.ctrlKey)) return
  const key = event.key.toLowerCase()
  if (key === 'p' && !event.shiftKey) {
    event.preventDefault()
    emit('search', 'file')
    return
  }
  if (key === 'f' && event.shiftKey) {
    event.preventDefault()
    emit('search', 'content')
  }
}

function onQuickOpen(rel: string, line?: number): void {
  emit('quick-open', rel, line)
}

async function onOpenExternal(): Promise<void> {
  const tab = activeTab.value
  if (!tab) return
  const res = await fileService.openExternal(props.dir, tab.rel)
  if (!res.ok) message.error(res.error || '打开失败')
}

function jumpToCandidate(candidate: EditorSymbolDef): void {
  candidateOpen.value = false
  void openFile(candidate.rel, { line: candidate.line, column: candidate.col })
}

async function loadToken(): Promise<void> {
  token.value = await fileService.rootToken(props.dir)
}

watch(
  () => props.dir,
  () => {
    // 切目录前先把上一个目录的展开/标签存回去
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = null
    if (!restoring) persistNow()
    sessionDir = props.dir
    tabs.value = []
    activeRel.value = ''
    selectionRange.value = null
    rootEntries.value = []
    children.value = {}
    expanded.value = new Set()
    restoring = false
    void loadToken()
    if (props.dir) {
      void bootTree()
      void refreshGitStatus()
      startStatusPolling()
    } else {
      stopStatusPolling()
    }
  }
)

// 打开新文件后把激活的标签滚进可视区（标签多了以后很容易藏到「保存」后面）
watch(activeRel, () => {
  void nextTick(() => {
    const el = tabStripEl.value?.querySelector<HTMLElement>('[data-active="true"]')
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
})

watch(activeRel, (rel) => {
  if (restoring) return
  if (rel) void revealTreeFile(rel)
})

// 展开节点 / 标签 / 选中文件任一变化都记下来，下次打开原样恢复
watch([expanded, activeRel, () => tabs.value.map((tab) => tab.rel).join('\n')], () =>
  schedulePersist()
)

watch(
  () => theme.isDark,
  () => {
    view?.dispatch({ effects: themeComp.reconfigure(themeExtensions()) })
  }
)

onMounted(() => {
  ensureView()
  void loadToken()
  if (props.dir) {
    void bootTree()
    void refreshGitStatus()
    startStatusPolling()
  }
  window.addEventListener('keydown', onGlobalKey)
  window.addEventListener('click', closeTreeMenu)
  window.addEventListener('resize', closeTreeMenu)
  window.addEventListener('blur', closeTreeMenu)
  window.addEventListener('focus', onWindowFocus)
  treeEl.value?.addEventListener('scroll', closeTreeMenu, { passive: true })
})

onBeforeUnmount(() => {
  if (blameTimer) clearTimeout(blameTimer)
  // 关浮窗时把最后状态立刻落盘，不等 250ms 的防抖
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = null
  if (!restoring) persistNow()
  stopStatusPolling()
  window.removeEventListener('keydown', onGlobalKey)
  window.removeEventListener('click', closeTreeMenu)
  window.removeEventListener('resize', closeTreeMenu)
  window.removeEventListener('blur', closeTreeMenu)
  window.removeEventListener('focus', onWindowFocus)
  treeEl.value?.removeEventListener('scroll', closeTreeMenu)
  view?.scrollDOM.removeEventListener('scroll', positionSelectionButton)
  view?.destroy()
  view = null
})

function focusEditor(): void {
  view?.focus()
}

defineExpose({
  openFile,
  hasDirty,
  focusEditor,
  /** 把顶栏输入框的方向键 / Enter / Esc 转给结果面板 */
  quickKey: (event: KeyboardEvent) => quickRef.value?.handleKey(event)
})
</script>

<template>
  <div ref="rootEl" class="absolute inset-0 flex">
    <!-- 文件树 -->
    <aside
      v-if="treeVisible"
      class="flex w-60 shrink-0 flex-col bg-[var(--ec-canvas)]"
      :class="
        treeSide === 'right'
          ? 'order-2 border-l border-[var(--ec-border)]'
          : 'border-r border-[var(--ec-border)]'
      "
    >
      <!-- 搜索框在树顶，点开即弹搜索面板；右侧是「在文件夹中打开」「刷新文件树」 -->
      <div class="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--ec-border)] px-2">
        <button
          type="button"
          class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-2 text-[11px] text-[var(--ec-fg-muted)] hover:border-[color-mix(in_srgb,var(--ec-accent)_45%,var(--ec-border))] hover:text-[var(--ec-fg)]"
          title="搜索文件或内容（⌘/Ctrl+P 文件，⌘/Ctrl+⇧+F 内容）"
          @click="emit('search', 'file')"
        >
          <SearchLineIcon width="12" height="12" class="shrink-0" />
          <span class="min-w-0 flex-1 truncate text-left">搜索</span>
        </button>
        <button
          type="button"
          class="shrink-0 rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)] disabled:opacity-40"
          :title="activeRel ? '在文件夹中打开当前文件' : '在文件夹中打开工作目录'"
          :disabled="!dir"
          @click="openActiveInFolder"
        >
          <FolderArrowRightIcon width="13" height="13" />
        </button>
        <button
          type="button"
          class="shrink-0 rounded p-1 text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
          title="刷新文件树"
          @click="refreshTree"
        >
          <RefreshCwIcon width="13" height="13" />
        </button>
      </div>
      <div ref="treeEl" class="min-h-0 flex-1 overflow-auto py-1">
        <p v-if="!dir" class="px-3 py-4 text-xs text-[var(--ec-fg-muted)]">请先在对话页选择目录</p>
        <p v-else-if="treeLoading" class="px-3 py-4 text-xs text-[var(--ec-fg-muted)]">加载中…</p>
        <button
          v-for="row in flatRows"
          :key="row.entry.rel"
          type="button"
          class="flex w-full items-center gap-1.5 py-[3px] pr-2 text-left text-xs hover:bg-[var(--ec-canvas-inset)]"
          :class="rowClass(row.entry.rel)"
          :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
          :data-rel="row.entry.rel"
          :title="row.entry.rel"
          @click="onRowClick(row)"
          @contextmenu="onRowContextMenu(row, $event)"
        >
          <ChevronRightLineIcon
            v-if="row.entry.dir"
            width="12"
            height="12"
            class="shrink-0 transition-transform"
            :class="expanded.has(row.entry.rel) ? 'rotate-90' : ''"
          />
          <FileIcon
            :name="row.entry.name"
            :dir="row.entry.dir"
            :open="expanded.has(row.entry.rel)"
            :size="13"
            class="shrink-0"
          />
          <span class="truncate">{{ row.entry.name }}</span>
        </button>
      </div>
      <p
        class="shrink-0 truncate border-t border-[var(--ec-border)] px-2 py-1.5 text-[10px] text-[var(--ec-fg-muted)]"
        :title="dir"
      >
        {{ dir || '未选择目录' }}
      </p>
    </aside>

    <!-- 文件树右键菜单 -->
    <div
      v-if="treeMenu"
      class="fixed z-[70] w-56 overflow-hidden rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] p-1 shadow-2xl"
      :style="{ left: `${treeMenu.x}px`, top: `${treeMenu.y}px` }"
      @click.stop
      @contextmenu.prevent.stop
    >
      <div class="truncate px-2.5 py-1.5 text-[11px] text-[var(--ec-fg-muted)]">
        {{ treeMenu.entry.name }}
      </div>
      <button
        type="button"
        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
        @click="copyTreePath('rel')"
      >
        <CodeIcon width="13" height="13" class="shrink-0 text-[var(--ec-fg-muted)]" />
        复制相对路径
      </button>
      <button
        type="button"
        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
        @click="copyTreePath('abs')"
      >
        <FolderLineIcon width="13" height="13" class="shrink-0 text-[var(--ec-fg-muted)]" />
        复制绝对路径
      </button>
      <button
        type="button"
        class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--ec-fg)] hover:bg-[var(--ec-canvas-inset)]"
        @click="openTreeInFolder"
      >
        <FolderArrowRightIcon width="13" height="13" class="shrink-0 text-[var(--ec-fg-muted)]" />
        在系统文件夹中打开
      </button>
    </div>

    <!-- 编辑区 -->
    <div class="relative flex min-w-0 flex-1 flex-col">
      <!-- 面包屑：当前文件路径 + 文件树开关 -->
      <div
        class="flex h-8 shrink-0 items-center gap-0.5 overflow-hidden border-b border-[var(--ec-border)] bg-[var(--ec-canvas-subtle)] px-2 text-[11px] text-[var(--ec-fg-muted)]"
      >
        <template v-if="activeSegments.length">
          <template v-for="(segment, index) in activeSegments" :key="`${segment}-${index}`">
            <ChevronRightLineIcon
              v-if="index > 0"
              width="10"
              height="10"
              class="shrink-0 opacity-60"
            />
            <span class="max-w-40 truncate" :title="activeTab?.rel">{{ segment }}</span>
          </template>
        </template>
        <span v-else class="truncate">{{
          dir ? dir.split('/').filter(Boolean).pop() : '工作区'
        }}</span>
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <button
            v-if="activeTab?.status === 'ok' && activeTab.kind === 'markdown'"
            type="button"
            class="rounded px-1.5 py-0.5 text-[11px] text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            title="切换预览/编辑"
            @click="activeTab.view = activeTab.view === 'preview' ? 'edit' : 'preview'"
          >
            {{ activeTab.view === 'preview' ? '源码' : '预览' }}
          </button>
          <button
            v-if="canEditText"
            type="button"
            class="flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11px]"
            :class="
              activeTab?.dirty
                ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                : 'text-[var(--ec-fg-muted)] hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]'
            "
            :disabled="saving"
            title="保存（⌘/Ctrl+S）"
            @click="save"
          >
            <SaveIcon width="11" height="11" />
            {{ saving ? '保存中…' : '保存' }}
          </button>
          <button
            type="button"
            class="rounded p-1 hover:bg-[var(--ec-canvas-inset)] hover:text-[var(--ec-fg)]"
            :title="treeVisible ? '隐藏文件树' : '显示文件树'"
            @click="toggleTree"
          >
            <PanelRightIcon width="12" height="12" />
          </button>
        </div>
      </div>
      <!-- 文件标签：右侧内联模式（详情面板）不展示，点树里的文件就地切换 -->
      <div
        v-if="treeSide !== 'right'"
        class="flex h-9 shrink-0 items-center border-b border-[var(--ec-border)] bg-[var(--ec-canvas)]"
      >
        <div ref="tabStripEl" class="flex min-w-0 flex-1 items-center overflow-x-auto">
          <div
            v-for="tab in tabs"
            :key="tab.rel"
            class="group flex h-9 shrink-0 cursor-pointer items-center gap-1.5 border-r border-[var(--ec-border)] px-3 text-xs"
            :class="
              tab.rel === activeRel
                ? 'bg-[var(--ec-canvas-subtle)] text-[var(--ec-fg)]'
                : 'text-[var(--ec-fg-muted)] hover:text-[var(--ec-fg)]'
            "
            :title="tab.rel"
            :data-active="tab.rel === activeRel ? 'true' : 'false'"
            @click="switchTo(tab)"
          >
            <span class="max-w-40 truncate">{{ tab.name }}</span>
            <span
              v-if="tab.dirty"
              class="h-1.5 w-1.5 rounded-full bg-[var(--ec-attention)]"
              title="未保存"
            />
            <button
              type="button"
              class="rounded p-0.5 opacity-0 hover:bg-[var(--ec-canvas-inset)] group-hover:opacity-100"
              title="关闭标签"
              @click.stop="closeTab(tab.rel)"
            >
              <XLineIcon width="11" height="11" />
            </button>
          </div>
        </div>
      </div>

      <div class="relative min-h-0 flex-1">
        <div
          v-show="activeTab?.status === 'ok' && !previewing"
          ref="editorEl"
          class="absolute inset-0 overflow-hidden"
        />
        <button
          v-if="selectionRange && activeTab?.status === 'ok' && !previewing"
          type="button"
          class="absolute z-20 flex h-7 items-center gap-1 rounded-lg bg-[var(--ec-accent)] px-2.5 text-[11px] font-medium text-[var(--ec-on-accent)] shadow-lg hover:brightness-110"
          :style="{ left: `${selectionPos.left}px`, top: `${selectionPos.top}px` }"
          :title="`添加 ${selectionLabel} 到对话`"
          @mousedown.prevent
          @click.stop="addSelectionToChat"
        >
          <PlusLineIcon width="12" height="12" />
          添加到对话
        </button>
        <PreviewPane
          v-if="previewing && activeTab"
          :dir="dir"
          :rel="activeTab.rel"
          :name="activeTab.name"
          :kind="activeTab.kind"
          :size="activeTab.size"
          :mime="activeTab.mime"
          :token="token"
          :content="activeTab.content"
          @edit="activeTab.view = 'edit'"
          @open-file="(rel) => openFile(rel)"
          @open-external="onOpenExternal"
        />
        <div
          v-else-if="!activeTab"
          class="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-[var(--ec-fg-muted)]"
        >
          <CodeIcon width="36" height="36" />
          从{{ treeSide === 'right' ? '右' : '左' }}侧文件树选择文件
        </div>
        <div
          v-else-if="activeTab.status === 'error'"
          class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center text-sm text-[var(--ec-fg-muted)]"
        >
          <p class="font-semibold text-[var(--ec-fg)]">{{ activeTab.name }}</p>
          <p>{{ activeTab.error }}</p>
        </div>
      </div>

      <div
        class="flex h-7 shrink-0 items-center gap-3 border-t border-[var(--ec-border)] bg-[var(--ec-canvas)] px-3 text-[11px] text-[var(--ec-fg-muted)]"
      >
        <span class="min-w-0 flex-1 truncate font-mono">{{ activeTab?.rel || '—' }}</span>
        <span v-if="selectionRange" class="shrink-0">{{ selectionLabel }}</span>
        <span v-if="activeTab?.status === 'ok'">{{ activeTab.dirty ? '未保存' : '已保存' }}</span>
        <span>UTF-8</span>
      </div>

      <!-- 快速搜索（输入框在 DevOverlay 顶栏，这里只出结果） -->
      <FileQuickOpen
        ref="quickRef"
        :visible="searchOpen"
        :dir="dir"
        :mode="searchMode"
        :query="searchQuery"
        @close="emit('search', 'close')"
        @open="onQuickOpen"
      />

      <!-- 多候选定义 -->
      <div
        v-if="candidateOpen && candidates.length > 0"
        class="absolute inset-x-8 top-12 z-40 mx-auto max-h-72 max-w-xl overflow-auto rounded-xl border border-[var(--ec-border)] bg-[var(--ec-canvas)] py-1 shadow-2xl"
      >
        <div
          class="flex items-center justify-between px-3 py-1 text-[11px] text-[var(--ec-fg-muted)]"
        >
          <span>找到 {{ candidates.length }} 处定义</span>
          <button type="button" class="hover:text-[var(--ec-fg)]" @click="candidateOpen = false">
            关闭
          </button>
        </div>
        <button
          v-for="candidate in candidates"
          :key="`${candidate.rel}:${candidate.line}:${candidate.col}`"
          type="button"
          class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-[var(--ec-canvas-inset)]"
          @click="jumpToCandidate(candidate)"
        >
          <span
            class="w-14 shrink-0 rounded bg-[var(--ec-canvas-inset)] px-1 py-0.5 text-center text-[10px] text-[var(--ec-fg-muted)]"
          >
            {{ candidate.kind }}
          </span>
          <span class="min-w-0 flex-1 truncate text-[var(--ec-fg)]">{{ candidate.rel }}</span>
          <span class="shrink-0 font-mono text-[var(--ec-fg-muted)]">:{{ candidate.line }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
