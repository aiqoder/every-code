/**
 * 工作空间 / 顶部导航 / 内置智能体 —— 浏览器回归。
 *
 * 运行：node tests/browser-regression.mjs
 *
 * 不触碰真实服务端与用户配置：
 * - Vite programmatic createServer 起 renderer（root=src/renderer，configFile:false）
 * - API 走本机 127.0.0.1 随机端口的 mock 服务
 * - window.api / window.electron 用 addInitScript 注入 mock
 * - Playwright 独立 headless Chromium，截图写到 /tmp/everycode-regression
 *
 * 只写 tests/，不改功能代码，也不改 package.json。
 */
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { createMockApi } from './support/mock-api.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..')
const shotDir = '/tmp/everycode-regression'

const require = createRequire(import.meta.url)
// 没有本地依赖时，可用 PLAYWRIGHT_PATH 指向任意已安装的 playwright；
// 否则交给 Node 沿祖先目录的 node_modules 解析。
const playwrightPath = process.env.PLAYWRIGHT_PATH || 'playwright'
let chromium
try {
  ;({ chromium } = require(playwrightPath))
} catch (err) {
  console.error(
    `无法加载 playwright（尝试：${playwrightPath}）。` +
      '请先安装：npm install --no-save playwright，或设置 PLAYWRIGHT_PATH 指向已安装目录。'
  )
  throw err
}

const results = []
function check(name, ok, detail = '') {
  if (!shouldRun(name)) return
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

function initPageScript({ apiBase, defaultDir, toolsDir, packages }) {
  // 登录态与稳定的 clientId（mock 服务端按用户 + clientId 绑定目录）。
  try {
    localStorage.setItem('everycode.apiBase', apiBase)
    localStorage.setItem('everycode.apiKey', 'mock-key')
    localStorage.setItem('everycode.clientId', 'mock-client')
    localStorage.setItem('everycode.theme', 'github-light')
    // 空间在上、目录在下：每个空间各自挂自己的目录，另加一个同路径目录，
    // 验证同路径仍按 workspaceId 隔离。
    localStorage.setItem(
      `everycode.workspace-dirs:${apiBase}:1:mock-client:1`,
      JSON.stringify(['/mock/space-a', '/mock/shared-path'])
    )
    localStorage.setItem(`everycode.workspace-current:${apiBase}:1:mock-client:1`, '/mock/space-a')
    localStorage.setItem(
      `everycode.workspace-dirs:${apiBase}:1:mock-client:2`,
      JSON.stringify(['/mock/space-b', '/mock/shared-path'])
    )
    localStorage.setItem(`everycode.workspace-current:${apiBase}:1:mock-client:2`, '/mock/space-b')
  } catch {
    /* about:blank 之类的早期文档没有 localStorage，忽略 */
  }

  // 调用记录落到 sessionStorage，跨导航/刷新累计，便于断言窗口 api 的调用。
  const readCalls = () => {
    try {
      const list = JSON.parse(sessionStorage.getItem('__mockCalls') || '[]')
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }
  const note = (name) => {
    const list = readCalls()
    list.push(name)
    sessionStorage.setItem('__mockCalls', JSON.stringify(list))
  }
  let currentWorkspace = defaultDir

  const loop = {
    dispatch: async () => ({ type: 'error', error: 'mock: dispatch disabled' }),
    startHttpProxy: async () => {},
    cancelHttpProxy: () => {},
    onHttpProxyFrame: () => () => {},
    getWorkspace: async () => {
      note('getWorkspace')
      return currentWorkspace
    },
    defaultWorkspace: async () => {
      note('defaultWorkspace')
      return defaultDir
    },
    listWorkspaceEntries: async () => {
      note('listWorkspaceEntries')
      return []
    },
    setWorkspace: async (path) => {
      note(`setWorkspace:${path}`)
      currentWorkspace = String(path || '')
      return currentWorkspace
    },
    setWorkspaceName: async () => {
      note('setWorkspaceName')
      return []
    },
    clearWorkspace: async () => {
      note('clearWorkspace')
      currentWorkspace = defaultDir
    },
    pickDirectory: async () => {
      note('pickDirectory')
      return '/mock/picked'
    },
    isDirectory: async () => true,
    listInventory: async () => {
      note('listInventory')
      return { toolsDir, tools: [], skills: [], toolNotes: [] }
    },
    listAgentHome: async () => {
      note('listAgentHome')
      // 主进程会过滤内置包：内置智能体由服务端硬编码，客户端只保留工具执行代码。
      return { toolsDir, packages, toolNotes: [] }
    },
    installPackage: async () => null,
    uninstallPackage: async () => {
      note('uninstallPackage')
    },
    getPackageEnv: async () => ({}),
    savePackageEnv: async () => null,
    clearPackageEnv: async () => null,
    setPackageRemoteId: async (id, remoteId) => {
      note(`setPackageRemoteId:${id}:${remoteId}`)
      const found = packages.find((item) => item.id === id)
      if (!found) return null
      found.remoteId = remoteId
      return { ...found }
    },
    openToolsDir: async () => {
      note('openToolsDir')
    }
  }

  // 旧版本任务摘要：默认没有旧文件；测试可通过 sessionStorage 注入 fixture。
  const schedule = {
    legacyTasks: async () => {
      try {
        const raw = sessionStorage.getItem('__legacySchedule')
        if (raw) return JSON.parse(raw)
      } catch {
        /* 解析失败按没有旧文件处理 */
      }
      return { fileFound: false, filePath: '', tasks: [], invalid: 0, runs: 0 }
    }
  }

  const updater = {
    version: async () => '1.3.0-test',
    check: async () => ({ packaged: false, version: '1.3.0-test' }),
    download: async () => false,
    install: async () => {},
    onStatus: () => () => {}
  }

  // 只注入 window.api；window.electron 保持 undefined，页面通过可选链处理。
  window.api = {
    loop,
    schedule,
    files: { pathForFile: () => '' },
    updater
  }
}

/** 只跑指定名字的检查（调试用）：TEST_ONLY='关键字1|关键字2'。 */
function shouldRun(name) {
  const filter = process.env.TEST_ONLY
  if (!filter) return true
  return filter.split('|').some((part) => part && name.includes(part))
}

async function main() {
  await mkdir(shotDir, { recursive: true })

  const mock = createMockApi()
  const mockPort = await mock.listen()
  const apiBase = `http://127.0.0.1:${mockPort}/api`

  const vite = await createViteServer({
    configFile: false,
    root: resolve(repo, 'src/renderer'),
    logLevel: 'error',
    plugins: [vue(), tailwindcss()],
    resolve: {
      alias: {
        '@': resolve(repo, 'src/renderer/src'),
        '@renderer': resolve(repo, 'src/renderer/src'),
        '@shared': resolve(repo, 'src/shared')
      }
    },
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      // 其他 agent 可能同时在改文件：关掉 watch/HMR，避免回归中途整页刷新。
      watch: null,
      hmr: false,
      fs: { allow: [repo] }
    }
  })
  await vite.listen()
  const origin = vite.resolvedUrls.local[0].replace(/\/$/, '')
  console.log(`Vite: ${origin}`)
  console.log(`Mock API: ${apiBase}`)

  const browser = await chromium.launch({ channel: 'chromium', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })

  const packages = [
    {
      id: 'coding-agent',
      name: '编程助手',
      description: '随软件自带的内置编程智能体',
      version: '1.0.0',
      author: 'every-code',
      avatar: '',
      systemPrompt: 'you are a coding agent',
      maxSteps: 20,
      remoteId: 501,
      skills: [],
      tools: [],
      hasUi: false,
      configured: false,
      installDir: '',
      builtin: true
    },
    {
      id: 'user-agent',
      name: '用户插件',
      description: '用户自己安装的智能体',
      version: '0.2.0',
      author: 'tester',
      avatar: '',
      systemPrompt: 'user agent',
      maxSteps: 10,
      remoteId: 502,
      skills: [],
      tools: [],
      hasUi: false,
      configured: false,
      installDir: '/mock/packages/user-agent',
      builtin: false
    }
  ]
  await context.addInitScript(initPageScript, {
    apiBase,
    defaultDir: '/mock/default',
    toolsDir: '/mock/tools',
    packages
  })

  const page = await context.newPage()
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const loc = msg.location()
      consoleErrors.push(`${msg.text()} @ ${loc.url || '(inline)'}`)
    }
  })
  const httpErrors = []
  page.on('response', (res) => {
    if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`)
  })
  page.on('pageerror', (err) => pageErrors.push(err.message))

  // WebSocket 客户端连接由 Playwright 接管，避免连真实 /clients/ws。
  await page.routeWebSocket('**/clients/ws*', (ws) => {
    ws.onMessage(() => {})
  })

  const shot = async (name) => {
    await page.screenshot({ path: resolve(shotDir, `${name}.png`), fullPage: false })
  }
  const hash = () => page.evaluate(() => decodeURIComponent(location.hash))

  /** 断言超时时打印现场，便于判断是功能问题还是测试时序问题。 */
  async function dump(label) {
    const info = await page
      .evaluate(() => ({
        hash: decodeURIComponent(location.hash),
        text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 1200)
      }))
      .catch((err) => ({ error: String(err) }))
    console.log(`\n[debug:${label}]`, JSON.stringify(info, null, 2))
    console.log(
      '[debug:requests]',
      mock.state.requests
        .slice(-12)
        .map(
          (item) =>
            `${item.method} ${item.path}${Object.keys(item.query).length ? `?${new URLSearchParams(item.query)}` : ''}`
        )
        .join('\n')
    )
    await page.screenshot({ path: resolve(shotDir, `debug-${label}.png`) }).catch(() => {})
  }
  const convSidebar = () =>
    page
      .locator('aside')
      .filter({ has: page.getByRole('heading', { name: '会话' }) })
      .first()
  const readCalls = () =>
    page.evaluate(() => {
      try {
        const list = JSON.parse(sessionStorage.getItem('__mockCalls') || '[]')
        return Array.isArray(list) ? list : []
      } catch {
        return []
      }
    })
  const pageText = async () => (await page.locator('body').innerText()).replace(/\s+/g, ' ')

  try {
    // ------------------------------------------------------------- 默认页
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    await page.getByText('空间A').first().waitFor()
    check('主窗口默认页为工作空间列表', (await page.getByText('空间A').count()) > 0)
    check('空间列表展示两个工作空间', (await page.getByText('空间B').count()) > 0)
    await shot('01-home')

    // ------------------------------------------------------------- 三个顶页签
    const nav = page.getByRole('navigation', { name: '主导航' })
    const tabTexts = await nav.getByRole('button').allTextContents()
    check(
      '顶部导航为 主窗口/智能体/设置 三个页签',
      tabTexts.length === 3 &&
        tabTexts[0].includes('主窗口') &&
        tabTexts[1].includes('智能体') &&
        tabTexts[2].includes('设置'),
      JSON.stringify(tabTexts)
    )
    check(
      '主窗口页签为当前页',
      (await nav.getByRole('button', { name: '主窗口' }).getAttribute('aria-current')) === 'page'
    )

    // ------------------------------------------------------------- 创建空间
    const stateBefore = mock.state.requests.length
    await page.getByRole('button', { name: '新建空间' }).first().click()
    await page.getByRole('dialog').getByText('新建工作空间').waitFor()
    await page.getByPlaceholder('例如：产品官网').fill('新空间C')
    await page.getByPlaceholder('这个工作空间用来做什么（可选）').fill('这是新空间 C 的描述')
    await page.getByRole('dialog').getByRole('button', { name: '设计' }).click()
    await page.getByRole('dialog').getByRole('button', { name: '创建' }).click()

    await page.waitForFunction(() => location.hash.includes('workspaceId=3'))
    const createReq = mock.state.requests
      .slice(stateBefore)
      .find((item) => item.method === 'POST' && item.path === '/workspaces')
    check(
      '创建空间提交 名称/描述/图标',
      Boolean(createReq) &&
        createReq.body.name === '新空间C' &&
        createReq.body.description === '这是新空间 C 的描述' &&
        createReq.body.icon === 'palette',
      JSON.stringify(createReq?.body)
    )
    const created = mock.state.workspaces.find((item) => item.name === '新空间C')
    check(
      'mock 侧已持久化新空间',
      Boolean(created) && created.description === '这是新空间 C 的描述'
    )
    check('创建后进入该空间对话页', (await hash()).includes('chat?workspaceId=3'), await hash())

    // ------------------------------------------------------------- 编辑空间
    await page.goto(`${origin}/#/`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '工作空间' }).waitFor()
    const cardA = page.locator('li').filter({ hasText: '空间A' }).first()
    await cardA.hover()
    await page.getByRole('button', { name: '编辑 空间A' }).click()
    await page.getByRole('dialog').getByText('编辑工作空间').waitFor()
    const editReqStart = mock.state.requests.length
    await page.getByPlaceholder('这个工作空间用来做什么（可选）').fill('空间 A 的新描述')
    await page.getByRole('dialog').getByRole('button', { name: '保存' }).click()
    await page.getByText('工作空间已更新').waitFor()
    const editReq = mock.state.requests
      .slice(editReqStart)
      .find((item) => item.method === 'PUT' && item.path === '/workspaces/1')
    check(
      '编辑空间提交 PUT /workspaces/1 且更新描述',
      Boolean(editReq) && editReq.body.description === '空间 A 的新描述',
      JSON.stringify(editReq?.body)
    )
    await page.getByText('空间 A 的新描述').first().waitFor()
    check('编辑后卡片展示新描述', (await page.getByText('空间 A 的新描述').count()) > 0)
    await shot('02-home-edited')

    // ------------------------------------------------------------- 进入空间 A
    await page.getByRole('button', { name: '进入工作空间 空间A' }).click()
    await page.waitForFunction(() => location.hash.includes('chat?workspaceId=1'))
    await page.getByRole('navigation', { name: '空间导航' }).getByText('空间A').waitFor()
    check(
      '进入空间 A 后地址保留 workspaceId=1',
      (await hash()).includes('workspaceId=1'),
      await hash()
    )
    await convSidebar().getByText('A 的对话').first().waitFor()
    check(
      '空间 A 只显示自己的会话',
      (await convSidebar().getByText('B 的对话').count()) === 0 &&
        (await convSidebar().getByText('A 的对话').count()) > 0
    )
    const dirSidebarA = page.getByRole('navigation', { name: '空间目录' })
    await dirSidebarA.waitFor()
    const dirTextA = (await dirSidebarA.innerText()).replace(/\s+/g, ' ')
    check(
      '空间 A 目录栏列出该空间的多个目录',
      dirTextA.includes('space-a') && dirTextA.includes('shared-path'),
      dirTextA
    )

    // 智能体全部来自本机安装包；会话内的选择只记在会话上，不再写全局「最近一次选择」。
    await page.getByRole('button', { name: '新对话' }).click()
    const agentMemory = await page.evaluate(() => ({
      legacy: localStorage.getItem('everycode.agentId'),
      preferred: localStorage.getItem('everycode.defaultAgent')
    }))
    check(
      '新对话不沿用上一个会话的智能体',
      agentMemory.legacy === null && agentMemory.preferred === null,
      JSON.stringify(agentMemory)
    )
    check(
      '未选择智能体时输入框展示第一个本机包',
      (await page.locator('form').first().innerText()).includes('编程助手'),
      await page.locator('form').first().innerText()
    )
    const agentSelect = page.locator('form [aria-haspopup="listbox"]').first()
    await agentSelect.click()
    const agentOptions = page.locator('[role="listbox"] [role="option"]')
    await agentOptions.first().waitFor({ timeout: 10000 })
    const optionTexts = await agentOptions.allTextContents()
    check(
      '对话页智能体下拉只列本机包，不再出现服务端智能体',
      optionTexts.some((text) => text.includes('用户插件')) &&
        !optionTexts.some((text) => text.includes('服务器智能体')),
      JSON.stringify(optionTexts)
    )
    // 会话选择的落盘形态：everycode.conversationAgentId:<apiBase>:<clientId> → { 会话 id: 包 id }。
    const storedConversationAgent = () =>
      page.evaluate(() => {
        for (let i = 0; i < localStorage.length; i += 1) {
          const key = localStorage.key(i) || ''
          if (!key.startsWith('everycode.conversationAgentId')) continue
          try {
            const map = JSON.parse(localStorage.getItem(key) || '{}')
            const hit = Object.values(map).find((value) => typeof value === 'string')
            if (hit) return hit
          } catch {
            /* 坏数据跳过 */
          }
        }
        return ''
      })
    const agentOption = agentOptions.filter({ hasText: '用户插件' }).first()
    await agentOption.click()
    await page.waitForTimeout(200)
    check('选择本机包后写回会话记录', (await storedConversationAgent()) === 'user-agent')
    await agentSelect.click()
    await agentOptions.filter({ hasText: '（默认）' }).first().click()
    await page.waitForTimeout(200)
    check('可以切回默认智能体', (await storedConversationAgent()) === 'coding-agent')
    const callsA = await readCalls()
    check(
      '空间 A 使用自己的目录',
      callsA.includes('setWorkspace:/mock/space-a'),
      callsA.filter((item) => item.startsWith('setWorkspace')).join(',')
    )
    await shot('03-space-a-chat')

    // ------------------------------------------------------------- 空间内页签
    const spaceNav = page.getByRole('navigation', { name: '空间导航' })
    await spaceNav.getByRole('button', { name: '任务', exact: true }).click()
    await page.waitForFunction(() => location.hash.includes('schedules?workspaceId=1'))
    try {
      await page.getByText('A 的任务').first().waitFor({ timeout: 15000 })
    } catch (err) {
      await dump('space-a-tasks')
      throw err
    }
    check(
      '切任务页签仍保留 workspaceId=1',
      (await hash()).includes('schedules?workspaceId=1'),
      await hash()
    )
    check(
      '空间 A 任务只显示自己的任务',
      (await page.getByText('B 的任务').count()) === 0 &&
        (await page.getByText('A 的任务').count()) > 0
    )
    await shot('04-space-a-tasks')

    await spaceNav.getByRole('button', { name: '对话', exact: true }).click()
    await page.waitForFunction(() => location.hash.includes('chat?workspaceId=1'))
    check(
      '切回对话页签同样保留 workspaceId=1',
      (await hash()).includes('chat?workspaceId=1'),
      await hash()
    )
    await convSidebar().getByText('A 的对话').first().waitFor()
    check('回到对话页仍是 A 的会话', (await convSidebar().getByText('A 的对话').count()) > 0)

    // ------------------------------------------------------------- 空间 B（同路径）
    await page.goto(`${origin}/#/`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '工作空间' }).waitFor()
    await page.getByRole('button', { name: '进入工作空间 空间B' }).click()
    await page.waitForFunction(() => location.hash.includes('chat?workspaceId=2'))
    await convSidebar().getByText('B 的对话').first().waitFor()
    check('空间 B 只显示自己的会话', (await convSidebar().getByText('A 的对话').count()) === 0)
    const callsB = await readCalls()
    check(
      '空间 B 使用自己的目录',
      callsB.includes('setWorkspace:/mock/space-b'),
      callsB.filter((item) => item.startsWith('setWorkspace')).join(',')
    )
    check(
      '同路径不同空间仍隔离会话',
      (await convSidebar().getByText('B 的对话').count()) > 0 &&
        (await convSidebar().getByText('A 的对话').count()) === 0
    )
    await page
      .getByRole('navigation', { name: '空间导航' })
      .getByRole('button', { name: '任务', exact: true })
      .click()
    await page.waitForFunction(() => location.hash.includes('schedules?workspaceId=2'))
    try {
      await page.getByText('B 的任务').first().waitFor({ timeout: 15000 })
    } catch (err) {
      await dump('space-b-tasks')
      throw err
    }
    check(
      '同路径不同空间仍隔离任务',
      (await page.getByText('B 的任务').count()) > 0 &&
        (await page.getByText('A 的任务').count()) === 0
    )
    await shot('05-space-b-tasks')

    // ------------------------------------------------------------- 智能体页看不到内置智能体
    await page.goto(`${origin}/#/agents`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '智能体', exact: true }).waitFor()
    const callsAgents = await readCalls()
    check('智能体页读取本机插件列表', callsAgents.includes('listAgentHome'))
    check(
      '已安装分区不展示内置智能体',
      (await page.getByText('编程助手').count()) === 0 &&
        (await page.getByText('内置', { exact: true }).count()) === 0,
      await pageText()
    )
    const installedCard = page.locator('article').filter({ hasText: '用户插件' }).first()
    await installedCard.waitFor()
    check(
      '用户安装的包有卸载按钮',
      (await installedCard.getByRole('button', { name: '卸载' }).count()) > 0
    )
    await page
      .getByRole('navigation', { name: '智能体' })
      .getByRole('button', { name: /服务器/ })
      .click()
    const serverAgentsText = await pageText()
    check(
      '服务器分区同样看不到内置智能体',
      !serverAgentsText.includes('编程助手') && serverAgentsText.includes('服务器智能体'),
      serverAgentsText
    )
    await shot('06-agents-no-builtin')

    await page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name: '设置' })
      .click()
    await page.getByRole('heading', { name: '设置' }).waitFor()
    check('设置页签可切换', (await hash()).includes('settings'))
    await shot('07-settings')

    // ------------------------------------------------------------- 深链与边界
    // 失效的 workspaceId 回主窗口，避免悄悄进入别的空间。
    await page.goto(`${origin}/#/chat?workspaceId=999`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    check('失效 workspaceId 回主窗口', (await hash()) === '#/', await hash())

    // 不带 workspaceId 的普通旧深链也回主窗口。
    await page.goto(`${origin}/#/schedules`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    check('无 workspaceId 的任务旧链接回主窗口', (await hash()) === '#/', await hash())

    // 对话深链：先交给 ChatView 解析服务端归属，再补上 workspaceId=2。
    await page.goto(`${origin}/#/chat?conversation=102`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => location.hash.includes('workspaceId=2'), null, {
      timeout: 15000
    })
    await page.waitForFunction(() => !location.hash.includes('conversation='), null, {
      timeout: 15000
    })
    await convSidebar().getByText('B 的对话').first().waitFor()
    check(
      '旧对话深链解析到其所属空间并清理参数',
      (await hash()).includes('workspaceId=2'),
      await hash()
    )
    check('解析后只展示所属空间的会话', (await convSidebar().getByText('A 的对话').count()) === 0)
    await shot('08-deeplink-conversation')

    // ------------------------------------------- 后端按 workspaceId 过滤
    mock.state.requests.length = 0
    await page.goto(`${origin}/#/chat?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await convSidebar().getByText('A 的对话').first().waitFor()
    const convReqA = mock.state.requests.filter((item) => item.path === '/conversations').pop()
    check(
      '会话列表请求带上 workspaceId=1',
      convReqA?.query.workspaceId === '1',
      JSON.stringify(convReqA?.query ?? {})
    )
    const spaceNavB = page.getByRole('navigation', { name: '空间导航' })
    await spaceNavB.getByRole('button', { name: '任务', exact: true }).click()
    await page.getByText('A 的任务').first().waitFor()
    const taskReqA = mock.state.requests.filter((item) => item.path === '/schedules/tasks').pop()
    check(
      '任务列表请求带上 workspaceId=1',
      taskReqA?.query.workspaceId === '1',
      JSON.stringify(taskReqA?.query ?? {})
    )

    await page.goto(`${origin}/#/chat?workspaceId=2`, { waitUntil: 'domcontentloaded' })
    await convSidebar().getByText('B 的对话').first().waitFor()
    const convReqB = mock.state.requests.filter((item) => item.path === '/conversations').pop()
    check(
      '切到空间 B 后会话请求改为 workspaceId=2',
      convReqB?.query.workspaceId === '2',
      JSON.stringify(convReqB?.query ?? {})
    )

    // ------------------------------------------- 慢请求竞态：A 的响应晚到不能覆盖 B
    // 让空间 A 的任务请求挂起，切到空间 B 后再放行 A 的响应。
    let releaseA = () => {}
    const gateA = new Promise((resolve) => {
      releaseA = resolve
    })
    const delayHook = async (req) => {
      if (req.path === '/schedules/tasks' && req.query.workspaceId === '1') await gateA
    }
    mock.state.hooks.push(delayHook)
    mock.state.requests.length = 0
    await page.goto(`${origin}/#/schedules?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => location.hash.includes('schedules?workspaceId=1'), null, {
      timeout: 15000
    })
    // 等服务端确实收到（被挂起的）A 请求。
    for (let i = 0; i < 100; i += 1) {
      if (mock.state.requests.some((item) => item.path === '/schedules/tasks')) break
      await page.waitForTimeout(100)
    }
    const pendingA = mock.state.requests.some((item) => item.path === '/schedules/tasks')
    check('空间 A 的慢请求已发出并处于挂起状态', pendingA)

    // SPA 内切回主窗口再进空间 B，避免整页刷新把旧实例直接销毁。
    await page.getByTitle('返回主窗口').click()
    await page.getByRole('heading', { name: '工作空间' }).waitFor()
    await page.getByRole('button', { name: '进入工作空间 空间B' }).click()
    await page.waitForFunction(() => location.hash.includes('chat?workspaceId=2'))
    await page
      .getByRole('navigation', { name: '空间导航' })
      .getByRole('button', { name: '任务', exact: true })
      .click()
    await page.getByText('B 的任务').first().waitFor()

    releaseA()
    mock.state.hooks = mock.state.hooks.filter((hook) => hook !== delayHook)
    await page.waitForTimeout(800)
    check(
      '迟到的空间 A 响应没有覆盖空间 B 的任务列表',
      (await page.getByText('B 的任务').count()) > 0 &&
        (await page.getByText('A 的任务').count()) === 0,
      await hash()
    )
    await shot('09-stale-response-race')

    // ------------------------------------------- 无效空间 ID
    mock.state.requests.length = 0
    await page.goto(`${origin}/#/schedules?workspaceId=999`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    check('无效 workspaceId 的任务链接回主窗口', (await hash()) === '#/', await hash())
    check(
      '无效 workspaceId 不发起任务查询',
      mock.state.requests.filter((item) => item.path === '/schedules/tasks').length === 0,
      mock.state.requests
        .filter((item) => item.path === '/schedules/tasks')
        .map((item) => JSON.stringify(item.query))
        .join(',')
    )

    // ------------------------------------------- 未登录直达 /schedules
    // 走界面退出登录，确保 store 内的登录态也清掉（只删 localStorage 不会刷新内存态）。
    await page.locator('.account-trigger').click()
    await page.getByRole('menuitem', { name: '退出登录' }).click()
    await page.getByRole('dialog', { name: '密钥' }).waitFor({ timeout: 15000 })
    mock.state.requests.length = 0
    await page.goto(`${origin}/#/schedules`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('dialog', { name: '密钥' }).waitFor({ timeout: 15000 })
    check('未登录直达任务页停在登录弹窗', (await page.getByRole('dialog').count()) > 0)
    await page
      .waitForFunction(() => location.hash === '#/', null, { timeout: 15000 })
      .catch(() => {})
    const unscopedTasks = mock.state.requests.filter(
      (item) => item.path === '/schedules/tasks' && !item.query.workspaceId
    )
    check(
      '未登录直达时不会请求全空间任务',
      unscopedTasks.length === 0,
      unscopedTasks.map((item) => JSON.stringify(item.query)).join(',')
    )

    await page.locator('form input[type="password"]').fill('mock-key')
    await page.getByRole('button', { name: '进入', exact: true }).click()
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    await page.getByText('空间A').first().waitFor({ timeout: 15000 })
    check(
      '重新登录后回到主窗口并加载空间',
      (await page.getByText('空间A').count()) > 0,
      await hash()
    )
    check(
      '登录后仍未出现不带 workspaceId 的任务查询',
      mock.state.requests.filter(
        (item) => item.path === '/schedules/tasks' && !item.query.workspaceId
      ).length === 0
    )
    await shot('10-login-direct-schedules')

    // ============================================================
    // 聊天迟到响应：旧账号 / 旧空间的长请求不能写进当前 timeline
    // ============================================================

    /** 在登录弹窗里以另一个密钥登录。 */
    async function loginWithKey(key) {
      const dialogBox = page.getByRole('dialog', { name: '密钥' })
      await dialogBox.waitFor({ timeout: 15000 })
      const form = dialogBox.locator('form')
      await form.locator('input[type="password"]').fill(key)
      await form.getByRole('button', { name: '进入', exact: true }).click()
      await dialogBox.waitFor({ state: 'detached', timeout: 15000 })
    }

    /** 通过账号菜单退出登录。 */
    async function logoutViaMenu() {
      await page.locator('.account-trigger').click()
      await page.getByRole('menuitem', { name: '退出登录' }).click()
      await page.getByRole('dialog', { name: '密钥' }).waitFor({ timeout: 15000 })
    }

    /** 等到指定接口被记录（被 gate 挂起的请求也会先记录）。 */
    async function waitForRequest(match, label) {
      for (let i = 0; i < 120; i += 1) {
        if (mock.state.requests.some(match)) return true
        await page.waitForTimeout(100)
      }
      await dump(`wait-request:${label}`)
      return false
    }

    const findRequests = (match) => mock.state.requests.filter(match)

    // ---- 1) 旧账号迟到的会话详情响应
    await page.goto(`${origin}/#/chat?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await page.getByText('A 的历史回答').first().waitFor({ timeout: 15000 })
    // 已有活跃会话时先开新对话，避免时间线与后续断言混淆。
    await page.getByRole('button', { name: '新对话' }).click()
    await page.waitForTimeout(300)

    let releaseDetail = () => {}
    const detailGate = new Promise((resolve) => {
      releaseDetail = resolve
    })
    const detailHook = async (req) => {
      if (req.method === 'GET' && req.path === '/conversations/101') await detailGate
    }
    mock.state.hooks.push(detailHook)
    mock.state.requests.length = 0

    await convSidebar()
      .getByRole('button', { name: /A 的对话/ })
      .first()
      .click()
    const detailStarted = await waitForRequest(
      (item) => item.method === 'GET' && item.path === '/conversations/101',
      'detail-101'
    )
    check('旧账号会话详情请求已发出并挂起', detailStarted)

    await logoutViaMenu()
    await loginWithKey('mock-key-2')
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    await page.goto(`${origin}/#/chat?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await convSidebar().getByText('还没有对话').waitFor({ timeout: 15000 })
    const markAfterLogin = mock.state.requests.length

    const completedBefore = mock.state.completed.length
    releaseDetail()
    mock.state.hooks = mock.state.hooks.filter((hook) => hook !== detailHook)
    await page.waitForTimeout(1200)
    const lateDetail = mock.state.completed
      .slice(completedBefore)
      .filter((item) => item.path === '/conversations/101')
    check(
      '旧账号详情响应确实在新账号加载之后才完成',
      lateDetail.length > 0,
      `completed=${lateDetail.length}`
    )

    check(
      '旧账号迟到的会话详情没有写进新账号 timeline',
      (await page.getByText('A 的历史回答').count()) === 0 &&
        (await page.getByText('A 的历史问题').count()) === 0,
      await pageText()
    )
    check(
      '新账号没有显示旧账号的会话',
      (await convSidebar().getByText('A 的对话').count()) === 0 &&
        (await convSidebar().getByText('还没有对话').count()) > 0
    )
    check(
      '新账号没有用旧会话 ID 重新发起 GET',
      findRequests(
        (item) =>
          item.path === '/conversations/101' &&
          item.query.api_key === 'mock-key-2' &&
          mock.state.requests.indexOf(item) >= markAfterLogin
      ).length === 0
    )
    await shot('11-chat-stale-detail-account')

    // ---- 2) 旧账号迟到的流式响应
    await logoutViaMenu()
    await loginWithKey('mock-key')
    await page.goto(`${origin}/#/chat?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await page.getByText('A 的历史回答').first().waitFor({ timeout: 15000 })

    mock.state.chatEvents = [{ type: 'text_delta', text: 'A 的旧回复' }]
    let releaseStream = () => {}
    const streamGate = new Promise((resolve) => {
      releaseStream = resolve
    })
    const streamHook = async (req) => {
      if (req.method === 'POST' && req.path === '/conversations/101/chat') await streamGate
    }
    mock.state.hooks.push(streamHook)
    mock.state.requests.length = 0

    const composer = page.locator('form textarea').first()
    await composer.fill('来自旧账号的消息')
    await page.getByRole('button', { name: '发送' }).click()
    const streamStarted = await waitForRequest(
      (item) => item.method === 'POST' && item.path === '/conversations/101/chat',
      'stream-101'
    )
    check('旧账号聊天流式请求已发出并挂起', streamStarted)

    await logoutViaMenu()
    await loginWithKey('mock-key-2')
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    await page.goto(`${origin}/#/chat?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await convSidebar().getByText('还没有对话').waitFor({ timeout: 15000 })
    const markAfterStreamLogin = mock.state.requests.length

    const streamCompletedBefore = mock.state.completed.length
    releaseStream()
    mock.state.hooks = mock.state.hooks.filter((hook) => hook !== streamHook)
    await page.waitForTimeout(1500)
    const lateStream = mock.state.completed
      .slice(streamCompletedBefore)
      .filter((item) => item.path === '/conversations/101/chat')
    check(
      '旧账号流式响应确实在新账号加载之后才完成',
      lateStream.length > 0,
      `completed=${lateStream.length}`
    )

    check(
      '旧账号迟到的流式内容没有写进新账号 timeline',
      (await page.getByText('A 的旧回复').count()) === 0 &&
        (await page.getByText('来自旧账号的消息').count()) === 0,
      await pageText()
    )
    check(
      '换号后没有用旧会话 ID 发流式请求或补拉详情',
      findRequests(
        (item) =>
          (item.path === '/conversations/101/chat' ||
            (item.method === 'GET' && item.path === '/conversations/101')) &&
          mock.state.requests.indexOf(item) >= markAfterStreamLogin
      ).length === 0
    )
    check('迟到流式响应过程中没有页面错误', pageErrors.length === 0, pageErrors.join(' | '))
    await shot('12-chat-stale-stream-account')

    // ---- 3) 同账号切到另一个空间后迟到的流式响应
    await logoutViaMenu()
    await loginWithKey('mock-key')
    await page.goto(`${origin}/#/chat?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await page.getByText('A 的历史回答').first().waitFor({ timeout: 15000 })

    mock.state.chatEvents = [{ type: 'text_delta', text: 'A 空间的迟到回复' }]
    let releaseSpaceStream = () => {}
    const spaceStreamGate = new Promise((resolve) => {
      releaseSpaceStream = resolve
    })
    let spaceGateUsed = false
    const spaceStreamHook = async (req) => {
      if (req.method === 'POST' && req.path === '/conversations/101/chat') {
        spaceGateUsed = true
        await spaceStreamGate
      }
    }
    mock.state.hooks.push(spaceStreamHook)
    mock.state.requests.length = 0

    await page.locator('form textarea').first().fill('A 空间运行中的问题')
    await page.getByRole('button', { name: '发送' }).click()
    const spaceStreamStarted = await waitForRequest(
      (item) => item.method === 'POST' && item.path === '/conversations/101/chat',
      'space-stream-101'
    )
    check('空间 A 的流式请求已发出并挂起', spaceStreamStarted)

    // SPA 内切到空间 B，让 A 的 ChatView 卸载。
    await page.getByTitle('返回主窗口').click()
    await page.getByRole('heading', { name: '工作空间' }).waitFor()
    await page.getByRole('button', { name: '进入工作空间 空间B' }).click()
    await page.waitForFunction(() => location.hash.includes('chat?workspaceId=2'))
    await convSidebar().getByText('B 的对话').first().waitFor({ timeout: 15000 })
    const markAfterSpaceSwitch = mock.state.requests.length

    const spaceCompletedBefore = mock.state.completed.length
    releaseSpaceStream()
    mock.state.hooks = mock.state.hooks.filter((hook) => hook !== spaceStreamHook)
    await page.waitForTimeout(1500)
    const lateSpaceStream = mock.state.completed
      .slice(spaceCompletedBefore)
      .filter((item) => item.path === '/conversations/101/chat')
    check(
      '空间 A 的流式响应确实在切到空间 B 之后才完成',
      lateSpaceStream.length > 0,
      `completed=${lateSpaceStream.length}`
    )

    check(
      '切到空间 B 后空间 A 的迟到流式内容没有出现',
      spaceGateUsed &&
        (await page.getByText('B 的对话').count()) > 0 &&
        (await page.getByText('A 空间的迟到回复').count()) === 0 &&
        (await page.getByText('A 空间运行中的问题').count()) === 0,
      await pageText()
    )
    check(
      '切到空间 B 后没有对空间 A 的会话补拉详情',
      findRequests(
        (item) =>
          item.method === 'GET' &&
          item.path === '/conversations/101' &&
          mock.state.requests.indexOf(item) >= markAfterSpaceSwitch
      ).length === 0
    )
    check(
      '切空间后地址仍是 workspaceId=2',
      (await hash()).includes('chat?workspaceId=2'),
      await hash()
    )
    await shot('13-chat-stale-stream-space')

    // ------------------------------------------- 旧版本任务显式导入
    await page.goto(`${origin}/#/schedules?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    await page.getByText('A 的任务').first().waitFor({ timeout: 15000 })
    // 打开会话会按会话目录改写空间绑定（先渲染后写回），前面的聊天场景可能留下
    // 迟到的写入。这里显式固定 A/B 的目录，避免 fixture 与实际绑定不一致造成假失败。
    const currentPath = '/mock/space-a'
    // 故意把空间 B 也登记同一目录，验证确认框会提示同目录多空间。
    await page.evaluate(
      ({ base, path }) => {
        localStorage.setItem(
          `everycode.workspace-dirs:${base}:1:mock-client:1`,
          JSON.stringify(['/mock/space-a', '/mock/shared-path'])
        )
        localStorage.setItem(`everycode.workspace-current:${base}:1:mock-client:1`, '/mock/space-a')
        localStorage.setItem(
          `everycode.workspace-dirs:${base}:1:mock-client:2`,
          JSON.stringify(['/mock/space-b', path])
        )
        localStorage.setItem(`everycode.workspace-current:${base}:1:mock-client:2`, '/mock/space-b')
        const fixture = {
          fileFound: true,
          filePath: '/mock/home/schedules.json',
          tasks: [
            {
              legacyId: 'legacy_current_1',
              name: '旧任务-当前空间',
              prompt: '旧任务-当前空间 的提示词',
              agentId: 'coding-agent',
              agentName: '编程助手',
              modelId: 11,
              workspace: path,
              rule: {
                repeat: 'daily',
                intervalMinutes: 60,
                time: '09:00',
                onceAt: '',
                weekdays: [1, 2, 3, 4, 5],
                monthDays: [1],
                month: 1,
                day: 1,
                startDate: '',
                endDate: ''
              },
              enabled: true,
              anchorDate: '',
              createdAt: '2026-11-01T08:00:00.000Z',
              updatedAt: '2026-11-01T08:00:00.000Z',
              lastRunAt: null,
              lastStatus: null,
              lastError: ''
            },
            {
              legacyId: 'legacy_other_1',
              name: '旧任务-外空间',
              prompt: '旧任务-外空间 的提示词',
              agentId: 'coding-agent',
              agentName: '编程助手',
              modelId: 11,
              workspace: '/mock/other-space',
              rule: {
                repeat: 'daily',
                intervalMinutes: 60,
                time: '09:00',
                onceAt: '',
                weekdays: [1, 2, 3, 4, 5],
                monthDays: [1],
                month: 1,
                day: 1,
                startDate: '',
                endDate: ''
              },
              enabled: true,
              anchorDate: '',
              createdAt: '2026-11-01T08:00:00.000Z',
              updatedAt: '2026-11-01T08:00:00.000Z',
              lastRunAt: null,
              lastStatus: null,
              lastError: ''
            }
          ],
          invalid: 0,
          runs: 3
        }
        sessionStorage.setItem('__legacySchedule', JSON.stringify(fixture))
      },
      { base: apiBase, path: currentPath }
    )
    mock.state.requests.length = 0
    // 先从任务页回到主窗口，确保再进任务页时组件重新挂载并读取旧文件摘要。
    await page.goto(`${origin}/#/`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: '工作空间' }).waitFor({ timeout: 15000 })
    await page.goto(`${origin}/#/schedules?workspaceId=1`, { waitUntil: 'domcontentloaded' })
    const legacyButton = page.getByRole('button', { name: '导入旧任务' })
    try {
      await legacyButton.waitFor({ timeout: 15000 })
    } catch (err) {
      await dump('legacy-banner')
      throw err
    }
    check(
      '任务页提示发现旧版本任务',
      (await page.getByText('发现旧版本任务 2 个').count()) > 0,
      await pageText()
    )

    await legacyButton.click()
    const legacyDialog = page.getByRole('dialog', { name: '导入旧版本任务' })
    await legacyDialog.waitFor({ timeout: 15000 })
    const legacyText = (await legacyDialog.innerText()).replace(/\s+/g, ' ')
    check(
      '导入确认明确目标空间与目录',
      legacyText.includes('空间A') && legacyText.includes(currentPath),
      legacyText
    )
    check('导入确认明确默认暂停', legacyText.includes('已暂停'), legacyText)
    check(
      '导入确认只列当前空间的旧任务',
      (await legacyDialog.getByText('旧任务-当前空间').count()) > 0 &&
        (await legacyDialog.getByText('旧任务-外空间').count()) === 0,
      legacyText
    )
    check('导入确认提示同目录多空间', legacyText.includes('同时绑定在其他空间'), legacyText)
    await shot('14-legacy-import-confirm')

    const legacyPostStart = mock.state.requests.length
    await legacyDialog.getByRole('button', { name: '导入', exact: true }).click()
    await legacyDialog.waitFor({ state: 'detached', timeout: 15000 })
    for (let i = 0; i < 100; i += 1) {
      if (
        mock.state.requests
          .slice(legacyPostStart)
          .some((item) => item.method === 'POST' && item.path === '/schedules/tasks')
      ) {
        break
      }
      await page.waitForTimeout(100)
    }
    const legacyPosts = mock.state.requests
      .slice(legacyPostStart)
      .filter((item) => item.method === 'POST' && item.path === '/schedules/tasks')
    check(
      '只上传当前空间的那一个旧任务',
      legacyPosts.length === 1 && legacyPosts[0].body?.name === '旧任务-当前空间',
      legacyPosts.map((item) => JSON.stringify(item.body)).join(' | ')
    )
    check(
      '上传体带当前空间、当前目录且默认停用',
      legacyPosts[0]?.body?.workspaceId === 1 &&
        legacyPosts[0]?.body?.workspace === currentPath &&
        legacyPosts[0]?.body?.enabled === false,
      JSON.stringify(legacyPosts[0]?.body ?? {})
    )
    const importedTask = mock.state.tasks.find((item) => item.name === '旧任务-当前空间')
    check(
      '服务端落库的导入任务是停用状态',
      Boolean(importedTask) && importedTask.enabled === false && importedTask.workspaceId === 1,
      JSON.stringify(importedTask ?? {})
    )
    check(
      '外空间旧任务没有出现在请求里',
      !legacyPosts.some((item) => JSON.stringify(item.body).includes('旧任务-外空间'))
    )
    await shot('15-legacy-import-done')
  } finally {
    // ------------------------------------------------------------- 错误汇总
    const benign = (text) =>
      /favicon|\.ico|@ \(inline\)|@ $/i.test(text) &&
      /Failed to load resource: the server responded with a status of 404/i.test(text)
    const realConsoleErrors = consoleErrors.filter((text) => !benign(text))
    console.log(
      'console errors:',
      realConsoleErrors.length ? realConsoleErrors : '(none besides favicon 404)'
    )
    if (consoleErrors.length !== realConsoleErrors.length) {
      console.log(
        'filtered console errors:',
        consoleErrors.filter((text) => !realConsoleErrors.includes(text))
      )
    }
    console.log('http >=400:', httpErrors.length ? httpErrors : 'none')
    check('无 pageerror', pageErrors.length === 0, pageErrors.join(' | '))
    check(
      '无 console error',
      realConsoleErrors.length === 0,
      realConsoleErrors.slice(0, 5).join(' | ')
    )
    if (pageErrors.length || realConsoleErrors.length) {
      console.log('\nconsole errors:', consoleErrors)
      console.log('page errors:', pageErrors)
    }

    await browser.close()
    await vite.close()
    await mock.close()

    const failed = results.filter((item) => !item.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    console.log(`screenshots: ${shotDir}`)
    if (failed.length) {
      console.log('\nFAILED:')
      for (const item of failed)
        console.log(`- ${item.name}${item.detail ? `: ${item.detail}` : ''}`)
      process.exitCode = 1
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
