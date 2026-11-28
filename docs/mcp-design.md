# MCP 模块与工具客户端隔离 · 开发方案

## 目标

1. 用户全局工具（tool_library origin=custom）按「用户 + 客户端」隔离：同一账号在台式机 / 笔记本各自维护自己的工具，页面互不可见。
2. 后台新增独立 MCP 模块：用户注册的 MCP Server 统一显示在「MCP 服务」分区；MCP 工具不进工具库、不在工具库页面显示。
3. MCP 工具能被智能体绑定并调用：服务端掌握工具目录（JSON Schema），客户端负责连接与执行。

## 总体链路

```text
控制台/桌面 MCP 页面
  → POST /api/mcp/servers        注册（user_id + client_id）
  → 桌面主进程 McpManager 连接    stdio / Streamable HTTP（官方 TS SDK）
  → tools/list 得到工具目录
  → POST /api/mcp/servers/:id/catalog   目录回传服务端落库 mcp_tools
智能体对话
  → defined_tools 挂载 MCP 工具：全局智能体（默认编程助手）自动挂载本账号全部启用工具，
    自建/包智能体按 agent_mcp_bindings 绑定
  → tool_call 帧 metadata 带 mcpServer/mcpTool
  → 桌面 dispatch 拦截 → McpManager.callTool → tool_result
```

执行方一律 client（桌面进程）。stdio 服务端无法代跑；HTTP MCP 也由桌面连，
避免服务端出网与内网可达性问题，v1 不做服务端执行。

## 数据模型（新增）

```text
mcp_servers        id user_id client_id name slug description transport(stdio|http)
                   command args_json env_json url headers_json enabled
                   status last_error last_synced_at created/updated
                   unique(user_id, client_id, slug)
mcp_tools          id server_id name model_name description input_schema_json enabled last_seen_at
                   unique(server_id, name)
agent_mcp_bindings id agent_id server_id tool_name(''=整个Server) created_at
                   unique(agent_id, server_id, tool_name)
```

model_name = `mcp__<slug>__<tool>`，只保留 [a-z0-9_]，超长截断加短哈希；
与内置/自定义工具重名时跳过并记日志。

## tool_library 客户端隔离

- 新增 `client_id` 列，默认 ''。
- 约定：'' = 共享/历史数据（所有客户端可见）；非空 = 仅该客户端可见。
- 自建工具创建时写入请求 clientId；包同步的工具写入包的 clientId。
- 查询（列表 / 智能体绑定选择器 / bundle 加载）过滤 `client_id IN ('', :clientId)`；
  clientId 为空（旧调用方）时不过滤，保持兼容。
- 条目带 `tool_version`（单字段，不做语义比较）：客户端 `client_inventory` 上报同名工具的 `toolVersion`，
  `tool_call` 帧再带 `toolVersion`；本机没有同版本实现时客户端拒绝执行，避免定义升级后静默跑旧实现。
- 唯一性校验从 (user_id, name) 变为 (user_id, client_id, name)。
- 接口：GET /library/tools?clientId=、POST/PUT 请求体带 clientId；桌面 api/library.ts 全部带上。

## REST 契约（/api/mcp，登录态）

```text
GET    /mcp/servers?clientId=          列表（含 toolCount、status）
POST   /mcp/servers                    创建 {clientId,name,transport,command,args,env,url,headers,enabled}
                                      slug 不再由界面填写：服务端由名称自动派生（中文名退化为 mcp-<8位哈希>，撞名追加 -2、-3）
PUT    /mcp/servers/:id                更新（须本人 + clientId 匹配）
DELETE /mcp/servers/:id                删除（级联 tools/bindings）
GET    /mcp/servers/:id/tools          工具目录
POST   /mcp/servers/:id/catalog        客户端回传 {tools:[{name,description,inputSchema}],error?}
PATCH  /mcp/tools/:id                  {enabled}
GET    /mcp/bindings?agentId=          该智能体的 MCP 绑定
PUT    /mcp/bindings                   {agentId, serverId, toolNames[]}  全量重建该 (agent,server) 绑定
```

catalog 用 HTTP 回传而非新 WS 帧：桌面已有带鉴权的 axios 通道，改动最小。

## 服务端挂载规则（defined_tools.go）

满足全部条件才暴露给模型：
1. 全局智能体（agents.user_id=0 且非包同步）：不需要绑定，直接取本账号在本客户端可见的
   全部启用 Server / 工具（Claude Code 式开箱即用，`MountMcpByDefault`）；
   其它智能体则要求 agent_mcp_bindings 命中（tool_name='' 视为整个 Server）；
2. server.enabled 且 server.client_id == executorClientID；
3. tool.enabled 且 input_schema_json 可解析；
4. 客户端在线（clientOnline）。

parameters 直接用 mcp_tools.input_schema_json（完整 JSON Schema，不压扁）。
run → callTarget WS，CallMetadata 增加 `mcpServer`(slug)、`mcpTool`(原名)。

## 桌面端

- 依赖：@modelcontextprotocol/sdk（v1 维护线，stdio + StreamableHTTP）。
- `src/main/loop/mcp/manager.ts`：
  - `sync(configs)`：diff 增删改，连接 enabled 的 server，listTools，返回每台 catalog/错误；
  - `call(slug, tool, args)`：路由到对应 client，content blocks 转文本（text 拼接、
    structuredContent 转 JSON、图片给占位说明），复用 150s 超时与 100KB 截断；
  - 退出时 close 全部；崩溃标记 error，下次 sync 重连。
- IPC：`loop:mcp-sync(configs)`；preload `loop.mcpSync`。
- dispatch：toolCall 且 metadata.mcpServer 非空 → manager.call，不走 runTool/inspectJsTools。
- 渲染层 `lib/mcpSync.ts`：登录 + clientId 就绪后拉 /mcp/servers → mcpSync → catalog 回传；
  MCP 页面保存/同步按钮触发同一路径。
- UI：AgentsView 新分区「MCP 服务」，McpPanel.vue：
  - server 列表（名称/传输/状态/工具数/启用开关；slug 仅内部路由用，界面不再展示与填写）；
  - 新建/编辑对话框（stdio: command+args+env；http: url+headers；无标识字段）；
  - 详情展开工具列表（名称/描述/启用开关）+「同步工具」按钮；
  - 绑定智能体：多选当前账号智能体，保存 PUT /mcp/bindings。
  - 全局智能体（含默认编程助手）不出现在绑定列表：它对本账号的 MCP 全量自动挂载，
    与 Claude Code 一致；绑定只用于自建/包智能体的精确授权。
- 工具库面板：api/library.ts 带 session.clientId；MCP 工具不出现在这里。

## 安全与边界

- MCP description 是不可信输入：只作为工具描述，不拼进 system prompt 指令区。
- stdio 子进程 env 只给用户配置的键值 + 精简 PATH；GUI 应用 PATH 与终端不同，
  command 建议绝对路径，找不到可执行文件时把错误回传 catalog 展示。
- 每 server 工具数上限 200；inputSchema 大小上限 64KB；名称/描述长度校验。
- 删除 server 级联删 tools 与 bindings；禁用 server 立即从模型工具集消失。

## 实施顺序

1. 后端 tool_library.client_id（模型/迁移/repo/logic/handler/包同步）。
2. 后端 MCP 模型 + repo + REST + defined_tools 挂载 + CallMetadata。
3. 桌面 McpManager + IPC + dispatch 拦截 + mcpSync。
4. 桌面 MCP 页面 + 工具库 clientId。
5. go test / typecheck / lint / build，重启后端联调。

## 不做（v1 之外）

- 服务端直连 HTTP MCP 执行；MCP resources/prompts；OAuth 授权流；
- every-code 反向作为 MCP Server；工具目录变更 WS 推送（用手动/启动同步）。

## 落地状态（2026-11-22）

全部实现并验证通过：

- 后端：`go build ./...`、`go test ./...` 全绿；新增 `internal/repository/mcp_test.go`（目录 upsert/裁剪、客户端隔离、级联删除、长名哈希）。服务已重启，/api/mcp/* 冒烟通过（注册→目录回传→modelName=mcp__slug__tool→跨客户端不可见→绑定→级联删除）。
- 桌面：typecheck / lint / build 通过，既有回归全过；新增 `tests/mcp-manager.test.mjs`（10/10，真实 stdio Server 连接→目录→调用→复用→禁用→坏命令错误目录）与 fixture `tests/fixtures/mcp-add-server.mjs`。
- 实现与方案的差异：无。SDK 用 @modelcontextprotocol/sdk 1.32.x（v1 维护线）；WS 上线自动同步一次（复用连接），页面「同步」按钮 force 重连。
- 注意：桌面需重启应用生效（主进程新增 IPC 与 dispatch 拦截）；stdio command 建议绝对路径（GUI PATH 与终端不同）。

## 传输方式（三种）

| transport | 规范 | 客户端传输类 | 字段 |
| --- | --- | --- | --- |
| `stdio` | 本机子进程 | `StdioClientTransport` | command / args / env |
| `http` | Streamable HTTP（2025-03-26） | `StreamableHTTPClientTransport` | url / headers |
| `sse` | 旧版 HTTP+SSE 双端点（2024-11-05） | `SSEClientTransport` | url（指向 /sse）/ headers |

`sse` 用于仍在用旧规范的服务端；新建服务优先选 `http`。回归测试 `tests/mcp-manager.test.mjs` 已含真实 SSE 服务端（`tests/fixtures/mcp-sse-server.mjs`）连接与调用，13/13 通过。