/** 编辑器文件 IPC 的共享类型。rel 一律相对根目录、/ 分隔。 */

export interface EditorDirEntry {
  name: string
  rel: string
  dir: boolean
  size: number
}

export interface EditorFileRead {
  ok: boolean
  /** ok=false 时的错误说明（越界、不存在等）。 */
  error?: string
  content?: string
  size?: number
  /** 二进制文件不进编辑器。 */
  binary?: boolean
  /** 超过体积上限，只提示不加载。 */
  tooLarge?: boolean
}

export interface EditorFileWrite {
  ok: boolean
  error?: string
  size?: number
}

/** 预览路由用的文件类型。先按扩展名判定，未知扩展名再嗅探内容。 */
export type EditorFileKind = 'text' | 'markdown' | 'image' | 'video' | 'audio' | 'pdf' | 'binary'

export interface EditorStat {
  ok: boolean
  error?: string
  kind?: EditorFileKind
  mime?: string
  size?: number
  /** mtime，毫秒。渲染进程用来判断缓存是否过期。 */
  mtime?: number
}

/** 文件名搜索结果。 */
export interface EditorFileHit {
  rel: string
  name: string
  dir: boolean
  size: number
}

export interface EditorFileSearch {
  ok: boolean
  error?: string
  items: EditorFileHit[]
  /** 索引条目到上限被截断，结果可能不全。 */
  truncated?: boolean
  /** 索引里一共多少个文件。 */
  total?: number
}

/** 内容搜索结果。行号从 1 开始，col 从 0 开始（与编辑器一致）。 */
export interface EditorContentHit {
  rel: string
  line: number
  col: number
  length: number
  text: string
}

export interface EditorContentSearch {
  ok: boolean
  error?: string
  items: EditorContentHit[]
  truncated?: boolean
}

export interface EditorSearchOptions {
  ignoreCase?: boolean
  regex?: boolean
  /** 文件名 glob，如 *.ts */
  glob?: string
}

/** 符号定义。line/col 从 1 开始（跳转直接用）。 */
export interface EditorSymbolDef {
  rel: string
  line: number
  col: number
  kind: string
  name: string
  /** 所属容器（类名 / 接收者），有则用于消歧。 */
  container?: string
}

export interface EditorDefinitionResult {
  ok: boolean
  error?: string
  /** 唯一命中时直接给出目标。 */
  rel?: string
  line?: number
  col?: number
  /** 唯一命中时的符号名，供调用方展示。 */
  name?: string
  /** 多个候选时供用户选择。 */
  candidates?: EditorSymbolDef[]
}

/**
 * 输入框里可点击的代码引用：`相对路径:起止行`。
 * 点击后跳回编辑器对应位置（从 from 行开始，必要时选中到 to 行）。
 */
export interface EditorLineRef {
  rel: string
  from: number
  to: number
}

/**
 * 打开文件时要落到的位置。line/column 从 1 开始；toLine 给了就选中整段行区间。
 */
export interface EditorOpenTarget {
  line?: number
  column?: number
  toLine?: number
}

/**
 * 一段被选中进对话的代码。
 * 一个 block 对应一段连续行；同一文件的多段选择拆成多个 block。
 */
export interface EditorContextBlock {
  rel: string
  name: string
  /** 代码围栏语言，取 LanguageDescription 的名字，例如 vue / typescript。 */
  language: string
  /** 1 起始，闭区间 */
  from: number
  to: number
  text: string
  /** 发送的是编辑器里的内容，磁盘上可能还是旧版本 */
  dirty: boolean
}
