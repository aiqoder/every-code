import { spawn } from 'node:child_process'

/**
 * agent-browser CLI 的一次调用。
 *
 * 内置工具不再走 MCP：每条命令直接 spawn 一次 CLI（应用里有常驻 daemon，
 * 热调几十毫秒），把 `--json` 的结构化结果原样带回来。这里只负责三件事：
 * 拼参数、挡掉会改写浏览器身份的全局参数、把失败讲清楚。
 */
export interface BrowserCliOptions {
  bin: string
  port: number
  session: string
  timeoutMs: number
  stdin?: string
}

export interface BrowserCliResult {
  ok: boolean
  data: unknown
  error: string
  ms: number
}

/** 允许作为第一段的子命令，与 agent-browser --help 的分组对齐。 */
export const BROWSER_COMMANDS: ReadonlySet<string> = new Set([
  'open',
  'read',
  'click',
  'dblclick',
  'type',
  'fill',
  'press',
  'keyboard',
  'hover',
  'focus',
  'check',
  'uncheck',
  'select',
  'drag',
  'upload',
  'download',
  'scroll',
  'scrollintoview',
  'wait',
  'screenshot',
  'pdf',
  'snapshot',
  'eval',
  'close',
  'back',
  'forward',
  'reload',
  'get',
  'is',
  'find',
  'mouse',
  'set',
  'media',
  'network',
  'cookies',
  'storage',
  'tab',
  'diff',
  'trace',
  'profiler',
  'record',
  'console',
  'errors',
  'highlight',
  'clipboard',
  'stream',
  'webmcp',
  'react',
  'vitals',
  'a11y',
  'pushstate',
  'skills',
  'batch'
])

/**
 * 会改变「连哪个浏览器、用哪个会话」的全局参数。脚本传这些等于绕开应用注入的
 * CDP 端点去驱动别的浏览器，一律拒绝。
 */
export const BROWSER_BLOCKED_FLAGS: ReadonlySet<string> = new Set([
  '--cdp',
  '--session',
  '--session-name',
  '--namespace',
  '--auto-connect',
  '--profile',
  '--provider',
  '-p',
  '--engine',
  '--executable-path',
  '--config',
  '--state',
  '--restore',
  '--headless',
  '--user-data-dir'
])

/** 把模型给的参数规整成 argv，同时做完白名单校验。 */
export function normalizeBrowserArgs(input: unknown[]): {
  args: string[]
  stdin?: string
  timeoutMs?: number
} {
  const list = input.slice()
  let options: { stdin?: string; timeoutMs?: number } = {}
  const tail = list[list.length - 1]
  if (tail && typeof tail === 'object' && !Array.isArray(tail)) {
    const record = tail as { stdin?: unknown; timeoutMs?: unknown }
    options = {
      stdin: record.stdin == null ? undefined : String(record.stdin),
      timeoutMs: Number(record.timeoutMs) || undefined
    }
    list.pop()
  }
  const args = list.map((item) => {
    if (item == null) throw new Error('命令参数不能是 null/undefined')
    return String(item)
  })
  if (!args.length) throw new Error('browser() 至少要给一个命令')
  const command = args[0]
  if (!BROWSER_COMMANDS.has(command)) {
    throw new Error(
      `不支持的子命令「${command}」。命令见工具说明，或先执行 await browser("skills","get","core")`
    )
  }
  for (const arg of args.slice(1)) {
    const head = arg.split('=', 1)[0]
    if (BROWSER_BLOCKED_FLAGS.has(head)) {
      throw new Error(`参数 ${head} 由应用统一管理，脚本里不能传`)
    }
  }
  return { args, stdin: options.stdin, timeoutMs: options.timeoutMs }
}

/** 执行一次 CLI 调用；`--json` 的 success/data/error 会拆成结构化结果。 */
export function runBrowserCli(args: string[], options: BrowserCliOptions): Promise<BrowserCliResult> {
  const argv = [
    '--cdp',
    String(options.port),
    '--session',
    options.session,
    '--json',
    ...args
  ]
  return new Promise((resolve) => {
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let settled = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.bin, argv, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } })
    } catch (err) {
      resolve({ ok: false, data: null, error: `无法启动 agent-browser：${messageOf(err)}`, ms: 0 })
      return
    }
    const finish = (result: Omit<BrowserCliResult, 'ms'>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ...result, ms: Date.now() - started })
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // 进程可能已经退出
      }
      finish({ ok: false, data: null, error: `命令超时（${options.timeoutMs}ms）：${args.join(' ')}` })
    }, options.timeoutMs)
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (err) => {
      finish({ ok: false, data: null, error: `无法启动 agent-browser：${messageOf(err)}` })
    })
    child.on('close', (code) => {
      const text = stdout.trim()
      if (text) {
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>
          if (parsed && typeof parsed === 'object' && 'success' in parsed) {
            const error = parsed.error
            const message =
              error == null ? '' : typeof error === 'string' ? error : previewText(error, 600)
            finish({
              ok: parsed.success !== false && !message,
              data: parsed.data === undefined ? null : parsed.data,
              error: message
            })
            return
          }
          // 不带 success 的命令（skills / session 之类）：把 data 提出来，少一层嵌套
          const payload =
            parsed && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed
          finish({ ok: code === 0, data: payload, error: code === 0 ? '' : stderr.trim() })
          return
        } catch {
          // 纯文本输出（skills get 的旧版本）走下面
        }
      }
      const errorText = stderr.trim() || (code === 0 ? '' : `退出码 ${code}`)
      finish({ ok: code === 0 && !errorText, data: text || null, error: errorText })
    })
    if (options.stdin != null) {
      try {
        child.stdin?.write(options.stdin)
      } catch {
        // 子进程可能已退出
      }
    }
    try {
      child.stdin?.end()
    } catch {
      // 忽略
    }
  })
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 单行化 + 截断，用于把对象塞进错误信息或步骤预览。 */
export function previewText(value: unknown, limit: number): string {
  let text: string
  if (typeof value === 'string') text = value
  else {
    try {
      text = JSON.stringify(value) ?? ''
    } catch {
      text = String(value)
    }
  }
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}