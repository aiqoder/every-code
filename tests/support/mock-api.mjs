/**
 * 浏览器回归用的本地 mock 服务端。
 * 响应统一是 { code: 0, data }，与 src/renderer/src/utils/request.ts 的合同一致。
 * 只监听 127.0.0.1 随机端口，不接触真实服务端或用户数据。
 */
import http from 'node:http'

const dailyRule = {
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
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
}

function send(res, data, status = 200) {
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ code: 0, data }))
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        resolve({})
      }
    })
  })
}

export function createMockApi() {
  const state = {
    user: { id: 1, username: 'tester', name: 'Tester', role: 'admin' },
    // 第二个账号用于验证换账号后旧身份数据不会混入。
    otherUser: { id: 2, username: 'tester-2', name: 'Tester 2', role: 'admin' },
    workspaces: [
      { id: 1, name: '空间A', description: '这是空间 A', icon: 'rocket' },
      { id: 2, name: '空间B', description: '这是空间 B', icon: 'bulb' }
    ],
    nextWorkspaceId: 3,
    models: [
      {
        id: 11,
        providerId: 1,
        providerName: 'Mock',
        name: 'mock-model',
        attachment: false,
        reasoning: false,
        reasoningOptions: [],
        temperature: true,
        inputCapabilities: ['text'],
        inputContextLimit: 200000,
        outputContextLimit: 8192,
        inputPrice: 0,
        outputPrice: 0,
        cachePrice: 0,
        editable: false
      }
    ],
    providers: [
      {
        id: 1,
        name: 'Mock',
        website: '',
        apiKey: '',
        openaiCompatibleBaseUrl: 'http://127.0.0.1:1/v1',
        anthropicBaseUrl: '',
        editable: false
      }
    ],
    // 智能体按服务端合同存完整详情：本机插件同步会 GET/PUT/POST /agents。
    // 内置智能体由服务端硬编码，不在这个列表里（客户端也看不到）。
    agents: [
      {
        id: 502,
        agentId: 'server-agent',
        name: '服务器智能体',
        description: '只在服务器上',
        systemPrompt: '',
        avatar: '',
        // 管理员在后台设置的默认项：未指定智能体时服务端用它。
        isDefault: true,
        maxSteps: 10,
        version: '1.0.0',
        tools: [],
        skills: []
      },
      {
        id: 503,
        agentId: 'only-server',
        name: '仅服务器可见',
        description: '没有对应的本机插件',
        systemPrompt: '',
        avatar: '',
        maxSteps: 10,
        version: '1.0.0',
        tools: [],
        skills: []
      }
    ],
    nextAgentId: 504,
    conversations: [
      {
        id: 101,
        title: 'A 的对话',
        modelId: 11,
        modelName: 'mock-model',
        clientId: 'mock-client',
        workspace: '/mock/space-a',
        workspaceId: 1,
        owner: 'mock-key',
        createdAt: '2026-11-18T08:00:00.000Z',
        updatedAt: '2026-11-18T08:00:00.000Z',
        messages: [
          {
            id: 1,
            role: 'user',
            content: 'A 的历史问题',
            toolCallId: '',
            toolName: '',
            metadata: ''
          },
          {
            id: 2,
            role: 'assistant',
            content: 'A 的历史回答',
            toolCallId: '',
            toolName: '',
            metadata: ''
          }
        ]
      },
      {
        id: 102,
        title: 'B 的对话',
        modelId: 11,
        modelName: 'mock-model',
        clientId: 'mock-client',
        workspace: '/mock/space-b',
        workspaceId: 2,
        owner: 'mock-key',
        createdAt: '2026-11-18T08:00:00.000Z',
        updatedAt: '2026-11-18T08:00:00.000Z'
      }
    ],
    nextConversationId: 103,
    nextMessageId: 3,
    nextTaskSeq: 0,
    tasks: [
      {
        id: 'task-a',
        workspaceId: 1,
        kind: 'daily',
        name: 'A 的任务',
        prompt: 'A prompt',
        // 新客户端提交的是服务端内置标识；旧任务里仍是 coding-agent，客户端会归一。
        agentId: 'eb_agent_coding_agent',
        agentName: '默认智能体',
        modelId: 11,
        workspace: '/mock/space-a',
        rule: dailyRule,
        enabled: true,
        anchorDate: '',
        createdAt: '2026-11-18T08:00:00.000Z',
        updatedAt: '2026-11-18T08:00:00.000Z',
        nextRunAt: null,
        lastRunAt: null,
        lastStatus: null,
        lastError: ''
      },
      {
        id: 'task-b',
        workspaceId: 2,
        kind: 'daily',
        name: 'B 的任务',
        prompt: 'B prompt',
        // 新客户端提交的是服务端内置标识；旧任务里仍是 coding-agent，客户端会归一。
        agentId: 'eb_agent_coding_agent',
        agentName: '默认智能体',
        modelId: 11,
        workspace: '/mock/space-b',
        rule: dailyRule,
        enabled: true,
        anchorDate: '',
        createdAt: '2026-11-18T08:00:00.000Z',
        updatedAt: '2026-11-18T08:00:00.000Z',
        nextRunAt: null,
        lastRunAt: null,
        lastStatus: null,
        lastError: ''
      }
    ],
    requests: [],
    /** 响应真正写完时记录，用于证明迟到响应确实在切换后才到达。 */
    completed: [],
    /** 聊天 SSE 依次下发的事件；测试可在发送前改写。 */
    chatEvents: [{ type: 'text_delta', text: '好的，已收到。' }],
    // 测试可挂异步钩子制造慢请求/竞态；钩子在记录请求之后、返回响应之前执行。
    hooks: []
  }

  function record(req, path, body) {
    const url = new URL(req.url, 'http://127.0.0.1')
    state.requests.push({
      method: req.method,
      path,
      query: Object.fromEntries(url.searchParams),
      body
    })
  }

  function conversationDetail(id) {
    const item = state.conversations.find((row) => row.id === id)
    if (!item) return null
    return { ...item, messages: item.messages || [] }
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS)
      res.end()
      return
    }
    const url = new URL(req.url, 'http://127.0.0.1')
    const path = url.pathname.replace(/^\/api/, '')
    const body = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req) : undefined
    const params = Object.fromEntries(url.searchParams)
    record(req, path, body)

    for (const hook of state.hooks) {
      try {
        await hook({ method: req.method, path, query: params, body })
      } catch {
        /* 钩子失败不应阻塞 mock 响应 */
      }
    }

    if (path === '/auth/me' && req.method === 'GET') {
      const user = params.api_key === 'mock-key' ? state.user : state.otherUser
      return send(res, { user })
    }

    if (path === '/workspaces' && req.method === 'GET') return send(res, { list: state.workspaces })

    if (path === '/workspaces' && req.method === 'POST') {
      const created = {
        id: state.nextWorkspaceId++,
        name: String(body?.name || ''),
        description: String(body?.description || ''),
        icon: String(body?.icon || 'folder')
      }
      state.workspaces.push(created)
      return send(res, created)
    }

    const wsMatch = path.match(/^\/workspaces\/(\d+)$/)
    if (wsMatch && req.method === 'PUT') {
      const id = Number(wsMatch[1])
      const found = state.workspaces.find((item) => item.id === id)
      if (!found) {
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ code: 404, msg: '工作空间不存在' }))
      }
      found.name = String(body?.name || found.name)
      found.description = String(body?.description ?? found.description)
      found.icon = String(body?.icon ?? found.icon)
      return send(res, found)
    }

    const wsImportMatch = path.match(/^\/workspaces\/(\d+)\/import$/)

    // 空间下的目录归入该空间：旧版本按目录保存的会话/任务进同一个空间。
    if (wsImportMatch && req.method === 'POST') {
      const id = Number(wsImportMatch[1])
      if (!state.workspaces.some((item) => item.id === id)) {
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ code: 404, msg: '工作空间不存在' }))
      }
      const clientId = String(body?.clientId || '')
      const paths = Array.isArray(body?.paths)
        ? body.paths.map((path) => String(path || '').trim())
        : []
      let bound = 0
      for (const conversation of state.conversations) {
        if (conversation.clientId !== clientId || conversation.workspaceId !== 0) continue
        if (!paths.includes(String(conversation.workspace || '').trim())) continue
        conversation.workspaceId = id
        bound += 1
      }
      for (const task of state.tasks) {
        if (task.clientId && task.clientId !== clientId) continue
        if (task.workspaceId !== 0) continue
        if (!paths.includes(String(task.workspace || '').trim())) continue
        task.workspaceId = id
        bound += 1
      }
      return send(res, { bound, unassigned: 0 })
    }

    if (path === '/agents' && req.method === 'GET') {
      const list = state.agents.map((item) => ({
        id: item.id,
        agentId: item.agentId,
        name: item.name,
        description: item.description,
        avatar: item.avatar || '',
        isDefault: item.isDefault === true
      }))
      return send(res, { list })
    }

    if (path === '/agents' && req.method === 'POST') {
      const created = {
        id: state.nextAgentId++,
        agentId: String(body?.agentId || ''),
        name: String(body?.name || ''),
        description: String(body?.description || ''),
        systemPrompt: String(body?.systemPrompt || ''),
        avatar: String(body?.avatar || ''),
        maxSteps: Number(body?.maxSteps) || 10,
        version: String(body?.version || ''),
        tools: Array.isArray(body?.tools) ? body.tools : [],
        skills: Array.isArray(body?.skills) ? body.skills : []
      }
      state.agents.push(created)
      return send(res, created)
    }

    const agentMatch = path.match(/^\/agents\/(\d+)$/)
    if (agentMatch && req.method === 'GET') {
      const found = state.agents.find((item) => item.id === Number(agentMatch[1]))
      if (!found) {
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ code: 404, msg: '智能体不存在' }))
      }
      return send(res, found)
    }

    if (agentMatch && req.method === 'PUT') {
      const found = state.agents.find((item) => item.id === Number(agentMatch[1]))
      if (!found) {
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ code: 404, msg: '智能体不存在' }))
      }
      Object.assign(found, body || {}, { id: found.id })
      return send(res, found)
    }

    if (path === '/llm-models' && req.method === 'GET') {
      return send(res, { list: state.models, total: state.models.length })
    }

    if (path === '/llm-providers' && req.method === 'GET') {
      return send(res, { list: state.providers, total: state.providers.length })
    }

    if (path === '/conversations' && req.method === 'GET') {
      const workspaceId = params.workspaceId ? Number(params.workspaceId) : undefined
      const owner = params.api_key || 'mock-key'
      const list = state.conversations.filter(
        (item) =>
          item.owner === owner && (workspaceId === undefined || item.workspaceId === workspaceId)
      )
      return send(res, { list, total: list.length })
    }

    if (path === '/conversations' && req.method === 'POST') {
      const created = {
        id: state.nextConversationId++,
        title: String(body?.title || '新对话'),
        modelId: body?.modelId,
        modelName: 'mock-model',
        clientId: String(body?.clientId || ''),
        workspace: String(body?.workspace || ''),
        workspaceId: body?.workspaceId,
        owner: params.api_key || 'mock-key',
        createdAt: '2026-11-18T09:00:00.000Z',
        updatedAt: '2026-11-18T09:00:00.000Z'
      }
      state.conversations.unshift(created)
      return send(res, created)
    }

    const convMatch = path.match(/^\/conversations\/(\d+)$/)
    if (convMatch && req.method === 'GET') {
      const owner = params.api_key || 'mock-key'
      const row = state.conversations.find((item) => item.id === Number(convMatch[1]))
      const detail = row && row.owner === owner ? conversationDetail(row.id) : null
      if (!detail) {
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ code: 404, msg: '对话不存在' }))
      }
      const payload = send(res, detail)
      state.completed.push({ path, apiKey: owner, method: 'GET', at: state.requests.length })
      return payload
    }

    const chatMatch = path.match(/^\/conversations\/(\d+)\/chat$/)
    if (chatMatch && req.method === 'POST') {
      res.writeHead(200, {
        ...CORS,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.on('error', () => {})
      // 让对话详情能反映这轮流式内容，便于断言旧响应是否被误用。
      const conversation = state.conversations.find((item) => item.id === Number(chatMatch[1]))
      if (conversation) {
        const reply = state.chatEvents
          .filter((event) => event.type === 'text_delta')
          .map((event) => event.text || '')
          .join('')
        const messages = conversation.messages || []
        if (body?.content) {
          messages.push({
            id: state.nextMessageId++,
            role: 'user',
            content: String(body.content),
            toolCallId: '',
            toolName: '',
            metadata: ''
          })
        }
        if (reply) {
          messages.push({
            id: state.nextMessageId++,
            role: 'assistant',
            content: reply,
            toolCallId: '',
            toolName: '',
            metadata: ''
          })
        }
        conversation.messages = messages
      }
      for (const event of state.chatEvents) {
        if (res.destroyed || res.writableEnded) break
        res.write(`data: ${JSON.stringify(event)}\n\n`)
      }
      if (!res.destroyed && !res.writableEnded) res.end()
      state.completed.push({
        path,
        apiKey: params.api_key || 'mock-key',
        method: 'POST',
        at: state.requests.length
      })
      return
    }

    const convWorkspaceMatch = path.match(/^\/conversations\/(\d+)\/workspace$/)
    if (convWorkspaceMatch && req.method === 'PUT') {
      const found = state.conversations.find((item) => item.id === Number(convWorkspaceMatch[1]))
      if (found) found.workspace = String(body?.workspace || '')
      return send(res, found || {})
    }

    const convTitleMatch = path.match(/^\/conversations\/(\d+)\/title$/)
    if (convTitleMatch && req.method === 'PUT') {
      const found = state.conversations.find((item) => item.id === Number(convTitleMatch[1]))
      if (found) found.title = String(body?.title || '')
      return send(res, found || {})
    }

    const convDeleteMatch = path.match(/^\/conversations\/(\d+)$/)
    if (convDeleteMatch && req.method === 'DELETE') {
      state.conversations = state.conversations.filter(
        (item) => item.id !== Number(convDeleteMatch[1])
      )
      return send(res, null)
    }

    if (path === '/schedules/tasks' && req.method === 'GET') {
      const workspaceId = params.workspaceId ? Number(params.workspaceId) : undefined
      const list = state.tasks.filter(
        (item) => workspaceId === undefined || item.workspaceId === workspaceId
      )
      return send(res, { list, total: list.length })
    }

    if (path === '/schedules/tasks' && req.method === 'POST') {
      const created = {
        id: `task-new-${++state.nextTaskSeq}`,
        workspaceId: body?.workspaceId,
        kind: body?.kind === 'daily' ? 'daily' : 'scheduled',
        name: String(body?.name || ''),
        prompt: String(body?.prompt || ''),
        agentId: String(body?.agentId || ''),
        agentName: String(body?.agentName || ''),
        modelId: body?.modelId ?? null,
        workspace: String(body?.workspace || ''),
        rule: body?.rule || dailyRule,
        enabled: body?.enabled !== false,
        anchorDate: String(body?.anchorDate || ''),
        createdAt: '2026-11-18T10:00:00.000Z',
        updatedAt: '2026-11-18T10:00:00.000Z',
        nextRunAt: null,
        lastRunAt: null,
        lastStatus: null,
        lastError: ''
      }
      state.tasks.push(created)
      return send(res, created)
    }

    if (path === '/schedules/runs' && req.method === 'GET') return send(res, { list: [] })

    if (path === '/schedules/tick' && req.method === 'POST') return send(res, { list: [] })

    // 未知接口返回空列表，避免回归脚本被无关接口阻断。
    return send(res, { list: [] })
  })

  return {
    state,
    server,
    listen() {
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port))
      })
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()))
    }
  }
}
