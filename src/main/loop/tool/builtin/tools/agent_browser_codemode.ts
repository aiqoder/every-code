import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentBrowserBin } from '../../../../browser/bin'
import { AGENT_BROWSER_SESSION, browserCdpPort } from '../../../../browser/cdp'
import {
  closeBrowserTabFromTool,
  createBrowserTabFromTool,
  focusBrowserTabFromTool,
  listBrowserTabsFromTool
} from '../../../../browser'
import type { BuiltinToolDefinition } from '../../types'
import { runBrowserCodemode, type CodeModeTabs } from '../lib/agentBrowser/codemode'
import { dataRoot } from '../../../paths'

/**
 * agent_browser_codemode —— 用一段脚本驱动应用内置浏览器（Code Mode）。
 *
 * 取代原来 agent-browser MCP 的 29 个细粒度工具：一个工具 + 一段命令手册，
 * 一次调用跑多步。模型写 JS，脚本在 vm 里跑，只能用 browser / emit / sleep / console。
 */

interface BrowserState {
  session: string
  targetId: string
}

/** 应用写的浏览器状态：会话名 + 详情面板里打开的标签（active 优先）。 */
function readBrowserState(): BrowserState {
  try {
    const raw = JSON.parse(readFileSync(join(dataRoot(), 'browser-cdp.json'), 'utf8')) as {
      session?: unknown
      active?: { targetId?: unknown } | null
      tabs?: Array<{ targetId?: unknown; active?: unknown }>
    }
    const tabs = Array.isArray(raw.tabs) ? raw.tabs.filter((tab) => tab && tab.targetId) : []
    const activeId =
      raw.active && typeof raw.active === 'object' ? String(raw.active.targetId || '') : ''
    const active =
      tabs.find((tab) => String(tab.targetId) === activeId) ||
      tabs.find((tab) => tab.active === true) ||
      tabs[tabs.length - 1]
    return {
      session: String(raw.session || '').trim(),
      targetId: active ? String(active.targetId) : ''
    }
  } catch {
    return { session: '', targetId: '' }
  }
}

/** 标签由应用自己建/关：Electron 的 CDP 不支持 Target.createTarget。 */
function tabHost(workspace?: string): CodeModeTabs {
  return {
    list: () => listBrowserTabsFromTool(),
    create: (url) => {
      // scope 传工作目录：面板按目录分桶，标签没 scope 就不会出现在任何面板里。
      const tab = createBrowserTabFromTool(url, workspace)
      return { id: tab.id, url: tab.url, title: tab.title }
    },
    close: (id) => closeBrowserTabFromTool(id)
  }
}

export const agentBrowserCodemodeTool: BuiltinToolDefinition = {
  name: 'agent_browser_codemode',
  version: '1.0.0',
  description: [
    '用一段 JavaScript 操作应用内置浏览器（详情面板里的网页）：脚本里每次 await browser(命令, ...参数) 执行一条 agent-browser 命令，用 emit(值) 输出结论（可以 emit 多次，结果按顺序全部回显）。一次调用可跑多步，不用反复调工具。',
    'browser() 返回 { ok, data, error }，失败会抛错中断脚本；参数也可以传数组，末位对象支持 { stdin, timeoutMs }。',
    '常用命令：open <url>；snapshot（refs 是对象 {e1:{name,role}}，结构在 data.snapshot 文本里）；click <选择器|@ref>；fill <选择器> <文本>；type <选择器> <文本>；press <键>；get title|url|value|text|html|count <选择器>；get attr <选择器> <属性名>（属性名是位置参数，不要写 --name）；wait 1000 / wait <选择器> / wait --text <文本> / wait --load networkidle；scroll up|down [px]；scrollintoview <选择器|@ref>；screenshot <绝对路径>；eval <js>；tab list|new <url>|close [序号|<tabId>]|<序号|tabId>（切换用 tab list 里的 index 序号，也可以直接给 tabId）；back|forward|reload；close；console；errors；network requests。',
    '页面在后台（面板没显示这个标签）时，click / check / uncheck / select 会自动改成脚本触发，步骤记录里标注「页面在后台，改用脚本触发」，结果与真实点击一致；此时视口是 0×0，eval("window.innerWidth") 这类布局值不可信，screenshot 会自动改整页截图。',
    '脚本沙箱里只有 browser / emit / sleep / console，没有 require、process、fs；要读写文件用 shell_exec 等其它工具。',
    '相对路径会按工作目录解析，截图建议直接写绝对路径。命令不确定时先 await browser("skills","get","core") 读官方用法。不要传 --cdp/--session 等全局参数，应用已注入。'
  ].join('\n'),
  parameters: [
    {
      name: 'code',
      type: 'string',
      description:
        '要执行的 JS（可用 await）。示例：const s = await browser("snapshot"); await browser("click", "@e3"); emit({ origin: s.data.origin })',
      required: true
    },
    {
      name: 'timeoutMs',
      type: 'number',
      description: '整段脚本超时，默认 60000，最大 120000',
      required: false
    }
  ],
  async run(args, ctx) {
    const code = String(args.code || '').trim()
    if (!code) return 'code 不能为空：传入要执行的 JavaScript 脚本'
    const state = readBrowserState()
    // 上一次调用建的标签可能被文件树挤到后面：先把它顶到面板最前面再跑脚本。
    if (state.targetId) focusBrowserTabFromTool(state.targetId)
    return runBrowserCodemode(code, {
      bin: agentBrowserBin(),
      port: browserCdpPort(),
      session:
        String(process.env.AGENT_BROWSER_SESSION || '').trim() ||
        state.session ||
        AGENT_BROWSER_SESSION,
      targetId: state.targetId,
      timeoutMs: Number(args.timeoutMs) || undefined,
      tabs: tabHost((ctx?.workspace || '').trim()),
      workspace: (ctx?.workspace || '').trim()
    })
  }
}
