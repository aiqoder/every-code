import vm from 'node:vm'
import { isAbsolute, resolve } from 'node:path'
import { normalizeBrowserArgs, previewText, runBrowserCli, type BrowserCliResult } from './exec'

/**
 * Code Mode：一次工具调用跑一段脚本，脚本里用 await browser(命令, ...) 操作页面。
 *
 * 上下文成本从「几十个工具 schema」压到一个工具；步骤从 N 次模型往返压成一次执行。
 * 脚本跑在 node:vm 里，只有 browser / emit / sleep / console，拿不到 require、process。
 */
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 120_000
const MAX_STEPS = 60
const MAX_STEP_MS = 45_000
const MAX_OUTPUT_CHARS = 20_000
/** 同步代码的执行上限：死循环靠它兜底，异步靠整体超时。 */
const SYNC_TIMEOUT_MS = 5_000
/** 导航类命令：跑完页面可能重新可见，缓存要失效。 */
const NAV_COMMANDS: ReadonlySet<string> = new Set([
  'open',
  'goto',
  'back',
  'forward',
  'reload',
  'tab'
])
/** 后台标签里点不动的命令：页面不可见时改走 eval。 */
const HIDDEN_ACTIONS: ReadonlySet<string> = new Set([
  'click',
  'dblclick',
  'check',
  'uncheck',
  'select'
])

export interface CodeModeTab {
  id: string
  targetId: string
  url: string
  title: string
  active: boolean
}

/**
 * 标签操作由应用侧提供：Electron 的 CDP 不支持 Target.createTarget / closeTarget，
 * 一旦走 CLI 的 `tab new` 就会报 Not supported。
 */
export interface CodeModeTabs {
  list(): CodeModeTab[]
  create(url?: string): { id: string; url: string; title: string }
  close(id: string): boolean
}

export interface CodeModeOptions {
  bin: string
  port: number
  session: string
  /** 详情面板当前标签的 CDP targetId；给了就先绑过去。 */
  targetId?: string
  timeoutMs?: number
  /** 给了就把 tab 系列命令交给应用自己处理。 */
  tabs?: CodeModeTabs
  /** 相对路径（截图等落盘命令）解析到这个目录。 */
  workspace?: string
}

interface Step {
  step: number
  command: string
  ok: boolean
  ms: number
  error: string
}

/** 上一次绑过的标签：同一个标签不重复绑，省一次 CLI 调用。 */
let boundKey = ''
/** 当前绑定到的 targetId：tab list 用它标出「工具正在操作哪个标签」。 */
let boundTarget = ''

export async function runBrowserCodemode(code: string, options: CodeModeOptions): Promise<string> {
  if (!options.port) {
    return '内置浏览器还没启动（拿不到 CDP 端口）。先在详情面板里打开一个网页，再重试。'
  }
  if (options.targetId && options.targetId !== '') {
    const key = `${options.port}:${options.session}:${options.targetId}`
    if (boundKey !== key) {
      const bound = await runBrowserCli(['tab', options.targetId], {
        bin: options.bin,
        port: options.port,
        session: options.session,
        timeoutMs: 15_000
      })
      if (!bound.ok) {
        return `绑定详情面板标签失败：${bound.error || '未知错误'}。标签可能刚被关掉，先在面板里重新打开页面再试。`
      }
      boundKey = key
      boundTarget = options.targetId
    }
  }

  const timeoutMs = Math.min(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
  const steps: Step[] = []
  const logs: string[] = []
  /** 每次 emit 都留着：脚本常常一组场景反复 emit，只回显最后一条会丢信息。 */
  const emits: Array<{ value: unknown; at: number }> = []
  /** 页面是否处于后台（WebContentsView 没显示）：隐藏页面上点不动，得改用脚本点击。 */
  let pageHidden: boolean | null = null

  const cli = (args: string[], timeout: number): Promise<BrowserCliResult> =>
    runBrowserCli(args, {
      bin: options.bin,
      port: options.port,
      session: options.session,
      timeoutMs: timeout
    })

  const readHidden = async (): Promise<boolean> => {
    if (pageHidden !== null) return pageHidden
    const probe = await cli(['eval', 'document.visibilityState'], 8_000)
    const result = probe.ok ? String((probe.data as { result?: unknown } | null)?.result ?? '') : ''
    pageHidden = result.indexOf('hidden') >= 0
    return pageHidden
  }

  /**
   * 页面在后台（面板没显示这个标签）时，真实鼠标事件会被丢掉：
   * CLI 会等 5 秒再默默返回成功，结果点了等于没点。这里改成脚本触发。
   */
  const hiddenAction = async (args: string[]): Promise<BrowserCliResult | null> => {
    const command = args[0]
    const selector = args[1]
    if (!HIDDEN_ACTIONS.has(command) || !selector) return null
    if (!(await readHidden())) return null

    const started = Date.now()
    const quoted = JSON.stringify(selector)
    let js: string
    if (selector.startsWith('@')) {
      // @ref 只有 CLI 认；后台页面里按「角色 + 名称」在 DOM 里反查
      if (command !== 'click' && command !== 'dblclick') return null
      const snap = await cli(['snapshot'], 15_000)
      const refs =
        (snap.data as { refs?: Record<string, { name?: string; role?: string }> } | null)?.refs ||
        {}
      const meta = refs[selector.slice(1)]
      if (!meta) {
        return {
          ok: false,
          data: null,
          error: `ref ${selector} 已过期，先 browser("snapshot") 重新取`,
          ms: Date.now() - started
        }
      }
      js = refClickScript(meta.role || '', meta.name || '')
    } else if (command === 'click' || command === 'dblclick') {
      js = `(() => { const el = document.querySelector(${quoted}); if (!el) return 'NOT_FOUND'; el.scrollIntoView({ block: 'center' }); el.click(); return el.tagName })()`
    } else if (command === 'check' || command === 'uncheck') {
      js = `(() => { const el = document.querySelector(${quoted}); if (!el) return 'NOT_FOUND'; el.checked = ${command === 'check'}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return el.checked })()`
    } else {
      const value = typeof args[2] === 'string' ? JSON.stringify(args[2]) : "''"
      js = `(() => { const el = document.querySelector(${quoted}); if (!el) return 'NOT_FOUND'; el.value = ${value}; el.dispatchEvent(new Event('change', { bubbles: true })); return el.value })()`
    }

    const run = await cli(['eval', js], 15_000)
    const ms = Date.now() - started
    if (!run.ok) return { ok: false, data: run.data, error: run.error, ms }
    const value = (run.data as { result?: unknown } | null)?.result
    if (String(value) === 'NOT_FOUND') {
      return { ok: false, data: null, error: `选择器 ${selector} 在页面上没找到`, ms }
    }
    return { ok: true, data: { [command]: selector, via: 'eval', result: value }, error: '', ms }
  }

  const browser = async (...input: unknown[]): Promise<BrowserCliResult> => {
    if (steps.length >= MAX_STEPS) {
      throw new Error(`脚本超过 ${MAX_STEPS} 条命令上限，请拆成多次调用`)
    }
    const native = await runTabCommand(input, options)
    if (native) {
      steps.push({
        step: steps.length + 1,
        command: input.map((item) => String(item)).join(' '),
        ok: native.ok,
        ms: native.ms,
        error: native.error
      })
      if (!native.ok) {
        throw new Error(
          `第 ${steps.length} 步失败：browser(${input
            .map((item) => JSON.stringify(item))
            .join(', ')}) -> ${native.error || '未知错误'}`
        )
      }
      return native
    }
    const { args: rawArgs, stdin, timeoutMs: stepTimeout } = normalizeBrowserArgs(input)
    const args = rawArgs
    if (NAV_COMMANDS.has(args[0])) pageHidden = null
    resolveOutputPath(args, options.workspace)
    const fallback = await hiddenAction(args)
    if (fallback) {
      steps.push({
        step: steps.length + 1,
        command: `${args.join(' ')}（页面在后台，改用脚本触发）`,
        ok: fallback.ok,
        ms: fallback.ms,
        error: fallback.error
      })
      if (!fallback.ok) {
        throw new Error(
          `第 ${steps.length} 步失败：browser(${args
            .map((item) => JSON.stringify(item))
            .join(', ')}) -> ${fallback.error || '未知错误'}`
        )
      }
      return fallback
    }
    let shotNote = ''
    if (args[0] === 'screenshot' && !args.includes('--full') && (await readHidden())) {
      args.splice(0, args.length, ...fullShotArgs(args))
      shotNote = '（页面在后台，视口为 0，自动改整页截图）'
    }
    const result = await runBrowserCli(args, {
      bin: options.bin,
      port: options.port,
      session: options.session,
      timeoutMs: Math.min(Number(stepTimeout) || MAX_STEP_MS, MAX_STEP_MS),
      stdin
    })
    // 页面在后台（视口 0×0）时普通截图会卡满 30s 再报 os error 35；整页截图在同一状态下稳定成功。
    if (!result.ok && args[0] === 'screenshot' && /os error 35/i.test(result.error || '')) {
      const retryArgs = fullShotArgs(args)
      const retried = await runBrowserCli(retryArgs, {
        bin: options.bin,
        port: options.port,
        session: options.session,
        timeoutMs: Math.min(Number(stepTimeout) || MAX_STEP_MS, MAX_STEP_MS)
      })
      steps.push({
        step: steps.length + 1,
        command: `${retryArgs.join(' ')}（普通截图失败，改整页截图重试）`,
        ok: retried.ok,
        ms: retried.ms,
        error: retried.error
      })
      if (!retried.ok) {
        throw new Error(
          `第 ${steps.length} 步失败：browser(${args
            .map((item) => JSON.stringify(item))
            .join(', ')}) -> ${retried.error || '未知错误'}`
        )
      }
      return retried
    }
    steps.push({
      step: steps.length + 1,
      command: `${args.join(' ')}${shotNote}`,
      ok: result.ok,
      ms: result.ms,
      error: result.error
    })
    if (!result.ok) {
      throw new Error(
        `第 ${steps.length} 步失败：browser(${args.map((item) => JSON.stringify(item)).join(', ')}) -> ${
          result.error || '未知错误'
        }`
      )
    }
    return result
  }

  const sandbox = {
    browser,
    emit(value: unknown) {
      emits.push({ value, at: steps.length })
    },
    sleep(ms: unknown) {
      const wait = Math.min(Math.max(Number(ms) || 0, 0), 10_000)
      return new Promise((resolve) => setTimeout(resolve, wait))
    },
    console: {
      log: (...args: unknown[]) => logs.push(args.map((item) => previewText(item, 400)).join(' ')),
      info: (...args: unknown[]) => logs.push(args.map((item) => previewText(item, 400)).join(' ')),
      warn: (...args: unknown[]) =>
        logs.push(`[warn] ${args.map((item) => previewText(item, 400)).join(' ')}`),
      error: (...args: unknown[]) =>
        logs.push(`[error] ${args.map((item) => previewText(item, 400)).join(' ')}`)
    }
  }

  const context = vm.createContext(sandbox, { name: 'agent_browser_codemode' })
  let returned: unknown
  try {
    const script = new vm.Script(`(async () => {\n${code}\n})()`, {
      filename: 'agent_browser_codemode.js'
    })
    const promise = script.runInContext(context, { timeout: SYNC_TIMEOUT_MS }) as Promise<unknown>
    returned = await Promise.race([
      promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`脚本整体超时（${timeoutMs}ms）`)), timeoutMs)
      )
    ])
  } catch (err) {
    return formatFailure(friendlyError(err), steps, logs, emits)
  }

  return formatSuccess(returned, steps, logs, emits)
}

/**
 * tab 系列命令交给应用处理（Electron 的 CDP 不支持建/关 target）。
 * 返回 null 表示不是 tab 命令，继续走 CLI。
 */
async function runTabCommand(
  input: unknown[],
  options: CodeModeOptions
): Promise<BrowserCliResult | null> {
  const host = options.tabs
  if (!host || String(input[0]) !== 'tab') return null
  const started = Date.now()
  const sub = input[1] === undefined ? 'list' : String(input[1])
  const done = (data: unknown): BrowserCliResult => ({
    ok: true,
    data,
    error: '',
    ms: Date.now() - started
  })
  const fail = (error: string): BrowserCliResult => ({
    ok: false,
    data: null,
    error,
    ms: Date.now() - started
  })

  try {
    if (sub === 'list') {
      return done({
        tabs: host
          .list()
          .map((tab, index) => ({ index: index + 1, ...tab, bound: tab.targetId === boundTarget }))
      })
    }
    if (sub === 'new') {
      const created = host.create(input[2] === undefined ? undefined : String(input[2]))
      const targetId = await waitTargetId(host, created.id, 4_000)
      if (!targetId) {
        return done({ tabId: created.id, url: created.url, title: created.title, targetId: '' })
      }
      await bindTarget(options, targetId)
      return done({ tabId: created.id, url: created.url, title: created.title, targetId })
    }
    if (sub === 'close') {
      const tabs = host.list()
      const want = input[2] === undefined ? '' : String(input[2])
      const pick = !want
        ? tabs.find((tab) => tab.targetId === options.targetId)
        : /^\d+$/.test(want)
          ? tabs[Number(want) - 1]
          : tabs.find((tab) => tab.id === want || (tab.targetId && tab.targetId === want))
      if (!pick) return fail(`没有第 ${want} 个标签`)
      const closed = host.close(pick.id)
      return closed ? done({ closed: pick.id, url: pick.url }) : fail('标签已经关掉了')
    }
    if (/^\d+$/.test(sub)) {
      const tabs = host.list()
      const pick = tabs[Number(sub) - 1]
      if (!pick) return fail(`没有第 ${sub} 个标签，先 browser("tab","list") 看一遍`)
      if (!pick.targetId) return fail('这个标签还没拿到 CDP targetId，等一下再试')
      await bindTarget(options, pick.targetId)
      return done({ index: Number(sub), ...pick })
    }
    // 模型常常直接拿 tabId / targetId 来切换：序号之外也认这两种 id。
    const byId = host.list().find((tab) => tab.id === sub || (tab.targetId && tab.targetId === sub))
    if (byId) {
      if (!byId.targetId) return fail('这个标签还没拿到 CDP targetId，等一下再试')
      await bindTarget(options, byId.targetId)
      return done(byId)
    }
    return null
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err))
  }
}

/** 新标签的 targetId 由应用异步抓取，轮询到出现为止。 */
async function waitTargetId(host: CodeModeTabs, id: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const tab = host.list().find((item) => item.id === id)
    if (tab && tab.targetId) return tab.targetId
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return ''
}

async function bindTarget(options: CodeModeOptions, targetId: string): Promise<void> {
  const bound = await runBrowserCli(['tab', targetId], {
    bin: options.bin,
    port: options.port,
    session: options.session,
    timeoutMs: 15_000
  })
  if (!bound.ok) throw new Error(`切换到标签 ${targetId} 失败：${bound.error || '未知错误'}`)
  boundKey = `${options.port}:${options.session}:${targetId}`
  boundTarget = targetId
}

/** 后台页面上按「角色 + 可访问名」反查元素并点击（等价于 CLI 的 @ref 点击）。 */
function refClickScript(role: string, name: string): string {
  return `(() => {
  const role = ${JSON.stringify(role)};
  const want = ${JSON.stringify(name)};
  const tagOk = (el) => {
    const tag = el.tagName;
    if (role === 'link') return tag === 'A';
    if (role === 'button') return tag === 'BUTTON' || el.getAttribute('role') === 'button';
    if (role === 'checkbox') return tag === 'INPUT' && el.type === 'checkbox';
    if (role === 'combobox') return tag === 'SELECT';
    if (role === 'textbox') return tag === 'INPUT' || tag === 'TEXTAREA';
    if (role === 'option') return tag === 'OPTION';
    return true;
  };
  const labelOf = (el) =>
    (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').trim();
  const hit = Array.from(
    document.querySelectorAll('a[href],button,input,select,textarea,option,[role]')
  ).find((el) => tagOk(el) && labelOf(el) === want);
  if (!hit) return 'NOT_FOUND';
  hit.scrollIntoView({ block: 'center' });
  hit.click();
  return hit.tagName;
})()`
}

/**
 * 落盘类命令的相对路径解析到工作目录：CLI 子进程的工作目录不固定，
 * 相对路径会落到守护进程那边，用户根本找不到文件。
 */
function resolveOutputPath(args: string[], workspace?: string): void {
  const command = args[0]
  if (command !== 'screenshot' && command !== 'pdf') return
  const target = args[1]
  if (!target || target.startsWith('-') || isAbsolute(target)) return
  const dir = (workspace || '').trim()
  if (!dir) return
  args[1] = resolve(dir, target)
}

/** 截图参数加上 --full（已经带了就不动）。 */
function fullShotArgs(args: string[]): string[] {
  if (args.some((item) => item === '--full' || item.startsWith('--selector'))) return args
  const [command, ...rest] = args
  const target = rest[0] && !rest[0].startsWith('-') ? rest[0] : ''
  const tail = target ? rest.slice(1) : rest
  return target ? [command, target, '--full', ...tail] : [command, '--full', ...tail]
}

/** 把 vm / 语法 / 超时这几类宿主错误翻成人话。 */
function friendlyError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  if (/Script execution timed out/i.test(message)) {
    return new Error('脚本同步执行超过 5 秒（多半是死循环），已强制中断')
  }
  if (err instanceof Error && err.name === 'SyntaxError') {
    return new Error(`脚本语法错误：${message}`)
  }
  return err instanceof Error ? err : new Error(message)
}

function summaryLine(steps: Step[]): string {
  const total = steps.reduce((sum, step) => sum + step.ms, 0)
  return `${steps.length} 条命令，累计 ${(total / 1000).toFixed(2)}s`
}

function formatSuccess(
  output: unknown,
  steps: Step[],
  logs: string[],
  emits: Array<{ value: unknown; at: number }>
): string {
  const parts = [`执行完成：${summaryLine(steps)}`]
  if (steps.length) {
    parts.push(
      steps
        .map((step) => `${step.step}. ${step.command}  ✓ ${(step.ms / 1000).toFixed(2)}s`)
        .join('\n')
    )
  }
  if (emits.length === 1) {
    parts.push(`输出：\n${renderEmit(emits[0].value)}`)
  } else if (emits.length > 1) {
    // 多条 emit 一条都别丢：模型常常一条脚本跑一组场景，逐条 emit 结果。
    const shown = emits.slice(-40)
    const skipped = emits.length - shown.length
    const body = shown
      .map((item, index) => {
        const no = skipped + index + 1
        return `[${no}] 第 ${item.at} 步后\n${renderEmit(item.value)}`
      })
      .join('\n\n')
    parts.push(
      `输出（${emits.length} 条 emit${skipped ? `，只列后 ${shown.length} 条` : ''}）：\n${body}`
    )
  } else if (output !== undefined) {
    parts.push(`输出：\n${renderEmit(output)}`)
  }
  if (logs.length) parts.push(`日志：\n${logs.slice(-20).join('\n')}`)
  return clip(parts.join('\n\n'))
}

function renderEmit(value: unknown): string {
  return typeof value === 'string' ? value : previewText(value, MAX_OUTPUT_CHARS)
}

function formatFailure(
  err: Error,
  steps: Step[],
  logs: string[],
  emits: Array<{ value: unknown; at: number }>
): string {
  const lines = [`脚本中断：${err.message}`]
  if (steps.length) {
    lines.push(
      `已完成 ${steps.length} 步：\n` +
        steps
          .map(
            (step) =>
              `${step.step}. ${step.command} ${step.ok ? '✓' : '✗'} ${(step.ms / 1000).toFixed(2)}s`
          )
          .join('\n')
    )
  }
  if (emits.length) {
    lines.push(
      `中断前的输出${emits.length > 1 ? `（${emits.length} 条）` : ''}：\n` +
        emits
          .slice(-20)
          .map((item) => `[第 ${item.at} 步后] ${renderEmit(item.value)}`)
          .join('\n')
    )
  }
  if (logs.length) lines.push(`日志：\n${logs.slice(-10).join('\n')}`)
  const last = steps[steps.length - 1]
  if (last && /outside the viewport/i.test(last.error)) {
    lines.push(
      '这条多半是面板当前没显示这个页面（视口 0×0）：先把详情面板切到该标签再点；确实要在后台点，可改用 browser("eval", "el.click()")。'
    )
  }
  lines.push(
    '排查建议：ref/选择器会过期，先 browser("snapshot") 重新取；页面没加载完就 browser("wait","--load","networkidle")；命令用法不确定就 browser("skills","get","core")。'
  )
  return clip(lines.join('\n\n'))
}

function clip(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…(输出已截断)` : text
}
