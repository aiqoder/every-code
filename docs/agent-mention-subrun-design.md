# 主智能体 + @召唤子智能体 · 设计说明

> 目标：会话绑定一个**主智能体**，全程不换人；用户（或主智能体）通过 **@** 请另一个智能体做一件事。
> 主智能体以「调用子智能体工具」的方式使用它，实现上由**服务端在同一个 loop 里新开一条子运行**，
> 客户端只看到一张结果卡片，不再驱动子会话。

## 一、核心概念与规则

1. **主智能体 = 会话的固定属性**

   新会话在输入框选定智能体（不选 = 服务端默认），第一条消息落库时绑定，之后不可更换。
   换人 = 开新会话，临时借力 = @召唤。

2. **@ 是意图，工具调用是事实**

   输入框 @某智能体 只是把「请谁做什么」写进消息；真正触发执行的是主智能体发起的
   `invoke_agent` 工具调用。主智能体负责把用户诉求整理成一份可独立执行的 task
   （补全指代、挑选必要上下文）。

3. **子运行在服务端执行，没有隐藏会话**

   `invoke_agent` 是服务端本地工具（`internal/logic/conversation/invoke_agent.go`），
   执行时在**当前 loop 内**用目标智能体的系统提示词和工具集跑一轮新的 `agentloop.Run`：
   全新的消息列表（只有 task + 背景），同一个工作目录，深度 +1。
   子运行不会出现在会话列表里，也不创建新会话记录；过程以 `SubagentRun` + 消息落库，
   供回退与审计。

4. **上下文隔离，产物共享**

   子运行不继承主会话历史；输入只有 task + 主智能体挑选的 context 摘录。
   文件系统是共享的（同一个项目目录），子智能体改的代码主智能体直接可见。
   主智能体等待 toolResult 期间自身 loop 暂停，天然串行。

5. **只展示结果卡片**

   子运行的思考与工具调用**不再实时镜像**到主会话。主会话时间轴上只有一张署名卡片：
   运行中显示「运行中」，结束后显示最终答复、改动过的文件与状态（完成 / 失败 / 已停止）。

## 二、端到端链路

```
用户输入 "@审查员 帮我看看这次改动"
  │ ChatComposer：@菜单 → chip → 发送时展开成结构化指令块
  ▼
主会话 chat.run（服务端 loop）
  │ 主智能体读到 mention 指令 → 发起工具调用 invoke_agent{agentId, task, context}
  ▼
服务端 invokeAgentTool.Execute（本地工具，不经客户端）
  │ 1. 校验目标智能体（本机包 → 共享 → 全局），拒绝自召唤、拒绝超深度
  │ 2. 取目标智能体的工具集，剥掉 Task / AskQuestion / invoke_agent
  │ 3. 解析目标智能体的系统提示词，起一轮子 agentloop.Run（Depth+1）
  │ 4. 跑完：取最终回复 + 产物清单，落库 SubagentRun
  ▼
toolResult（字符串化 JSON）回到主 loop
  │ 主智能体拿到 {ok, summary, artifacts, ...} → 汇总/继续干活
  ▼
主会话时间轴：用户气泡 → invoke_agent 结果卡片 → 主智能体回复
```

### 为什么在服务端执行（决策记录）

- **窗口关了也能跑**：旧实现由渲染进程建隐藏会话、跑子运行，客户端一断子任务就失败。
  服务端执行后子运行跟随主运行的连接生命周期，与界面是否打开无关。
- **少一条协议链路**：不再需要「服务端 → 主进程 IPC → 渲染层 → 回包」的往返，
  也没有隐藏会话注册表、串行队列、孤儿清理这些客户端状态。
- **复用服务端的 loop**：`agentloop.Run` 已支持深度限制、工具集、系统提示词解析与
  `SaveSubagent` 落库，子运行就是一次带 `Depth+1` 的普通运行。
- **代价**：子运行期间无法从界面实时看到思考与工具调用；结果以卡片呈现（已确认的口径）。

## 三、协议与数据

### 1. @提及的消息展开（渲染进程 → 服务端）

沿用 `inlineContexts` 的思路，chip 在发送时就地展开，每条提及只出现一次：

```
@代码审查员 帮我看看这次改动

<agent-mention id="pkg_reviewer" name="代码审查员" />
```

主智能体的系统提示词追加一条规则（仅当工具集里有 `invoke_agent` 时注入）：

> 消息中出现 `<agent-mention>` 时，先把用户诉求整理成独立可执行的 task，
> 调用 `invoke_agent`（agentId 用 mention 的 id），不要自己替它完成专业工作。
> 你的汇总要注明结果来自谁，不要冒充。

一条消息多个 @ = 多个 mention 块，主智能体可依次发起多次工具调用。

### 2. 工具 `invoke_agent`（服务端本地工具）

定义登记在服务端全局工具库（`agentdef.CodingToolSchema`），协议标为
`AgentProtocolLocal`：客户端清单不再上报它，服务端也不需要客户端实现。

```jsonc
// 参数
{
  "agentId": "pkg_reviewer",       // 目标智能体，必填
  "task": "审查 src/foo.ts 本次未提交改动，重点看边界条件", // 必填，独立可执行
  "context": "用户原话：…\n相关文件：src/foo.ts\n主会话结论摘录：…", // 选填
  "timeoutSec": 600                 // 选填，默认 600，上限 1800
}
// 返回（toolResult，字符串化 JSON）
{
  "ok": true,
  "summary": "子智能体最终回复全文（超 8000 字符截断）",
  "artifacts": ["src/foo.ts", "docs/review-notes.md"], // 子运行里 write/edit/rm 过的文件
  "conversationId": 0,              // 没有隐藏会话，恒为 0
  "error": "",
  "agentName": "代码审查员",
  "agentAvatar": "…",
  "stopped": false
}
```

约束：

- 目标必须可解析（客户端包 → 共享包 → 全局包）；等于主智能体自己时直接报错。
- **深度**：子运行 `Depth+1`，超过 `MaxDepth`（默认 2）拒绝，所以最多再召唤一层。
- 子运行的工具集剥掉 `Task`（不再派生）、`AskQuestion`（没人接提问）与 `invoke_agent`。
- 工具自身超时 = 1800s + 60s，覆盖子运行上限与收尾。
- 用户停止主运行时，父 ctx 取消自然传导进子运行；工具返回 `{ok:false, stopped:true, error:"已停止"}`，
  子运行按「已停止」落库，不返回中断信号。
- 子运行的 `RootToolCallID` 指向主会话这次工具调用，回退主会话时一并删除
  （`DeleteSubagentRunsByRootToolCalls`）。

### 3. 子运行的存储

`SubagentRun` + 子运行消息由服务端 `SaveSubagent` 写入，字段：
`AgentID`（目标）、`ParentAgentID`（主智能体）、`ParentToolCallID`、`RootToolCallID`、
`Description`（task）、`SubagentType = "invoke_agent"`、`Status`、`Error`、`Messages`。
主 ctx 已取消时用 `context.WithoutCancel` 落库，避免用户点了停止就丢掉记录。

客户端保留 `hiddenConversations` 注册表只为**过滤历史遗留的隐藏会话**（旧版本生成的
子会话仍在服务端列表里），不再写入新条目。

## 四、前端 UI

### 1. @菜单与 chip（ChatComposer）

- 复用 `useSkillSlash` 的交互骨架：输入 `@` 弹菜单，列表 = 可用智能体（排除主智能体），
  支持拼音/名称过滤、键盘上下选择。
- 选中插入 chip（头像 + 名称），与引用胶囊同一套删除/光标规则；历史消息从标记还原 chip。
- 「/」技能菜单不受影响，两者可共存。

### 2. 结果卡片（SubAgentSection，挂在主会话时间轴）

`invoke_agent` 的 tool 事件不渲染成通用工具行，而是一张署名卡片：

```
┌ 🤖 代码审查员                          [运行中 / 已完成 / 失败 / 已停止] ▾ ┐
│ 发现两处边界问题：…（最终答复，Markdown）                                  │
│ 执行过程（默认收起）：任务说明 + 产物 src/foo.ts · docs/review-notes.md     │
└───────────────────────────────────────────────────────────────────────────┘
```

- 数据来源只有两处：工具参数里的 `task`，以及 toolResult 里的结果 JSON。
  卡片不读任何客户端子运行状态。
- 运行中（`item.pending`）显示「运行中」；结束后按 `stopped` / `error` 显示已停止 / 失败。
- 答复正文去重：主智能体若把子智能体的答复原样重复一遍，时间轴只保留一处。

### 3. 顶部状态条（已移除）

原 ActiveAgentBanner 只反映主智能体自己的生成状态。现已删除：运行中的反馈
由时间轴底部「正在生成…」与输入框停止键承担，顶部不再额外挂一条状态条。

### 4. 会话级 UI

- 会话列表：过滤历史隐藏会话（注册表只读）。
- 停止按钮：停主运行；服务端把取消传导给正在跑的子运行。
- 删除会话：正常删除；子运行记录随主会话回退/删除由服务端处理。

## 五、生命周期与异常

| 场景 | 行为 |
| --- | --- |
| 用户停主会话 | 父 ctx 取消 → 子运行中断 → 卡片显示「已停止」，子运行按已停止落库 |
| 子运行超时 | 默认 600s（可传至 1800s）；超时 ctx 取消，卡片按失败/已停止呈现 |
| 子运行失败 | 不影响主运行状态；错误原文进 toolResult，主智能体决定重试/换人/说明 |
| 删除/回退主会话 | 服务端按 `RootToolCallID` 删除对应子运行记录 |
| 换账号 | 客户端清空运行中心；服务端子运行属于旧身份，不受影响 |
| 目标智能体不可用 | 解析失败，错误 toolResult：「智能体 X 已不可用」，主智能体转告用户 |
| 客户端未运行 | 主运行本身就不存在；子运行是服务端 loop 的一部分，不需要客户端 |

## 六、安全与成本

- **权限即绑定**：子运行只能用它自己绑定的工具/技能/MCP，召唤不放大权限。
- **task 是模型转述**：卡片同时保留任务说明与最终答复，用户能核对主智能体有没有曲解。
- **成本**：子运行的 token 计入主运行所在账号；落库的 `SubagentRun` 保留消息供审计。

## 七、实施状态

**服务端（chengzi-agent-server）**

```
internal/logic/conversation/invoke_agent.go      新增：本地工具、子运行、结果 JSON、落库
internal/logic/conversation/invoke_agent_test.go 新增：挂载条件、自召唤/深度/参数、超时、工具集过滤、结果格式
internal/logic/conversation/defined_tools.go     改：invoke_agent 特判为本地工具，挂载只要求客户端在线
internal/agentdef/predefined.go                  改：invoke_agent 协议改为 Local，默认包不再包含
internal/agentdef/coding_tools.go                改：描述改为服务端执行
internal/handler/custom/chat_ws.go               改：旧客户端上报 invoke_agent 时静默丢弃
internal/logic/conversation/chat_logic.go        改：系统提示词注入条件不变
```

**客户端（every-code）**

```
src/main/loop/tool/builtin/tools/invoke_agent.ts  删除
src/main/subAgent.ts、src/shared/subAgent.ts      删除（IPC 通道与信封）
src/renderer/src/stores/subRunStore.ts            删除（隐藏会话、队列、级联停止、孤儿清理）
src/renderer/src/lib/subRunTrace.ts               删除（主运行上下文与状态条文案）
src/shared/loop.ts                                改：CLIENT_TOOL_NAMES 去掉 invoke_agent
src/preload/index.ts, index.d.ts                  改：移除 subAgent 桥
src/main/index.ts                                 改：不再注册召唤通道
src/main/loop/tool/builtin/index.ts               改：不再注册 invoke_agent
src/renderer/src/views/chat/ChatView.vue          改：移除子运行接线，保留隐藏会话过滤
src/renderer/src/views/chat/components/SubAgentSection.vue   改为纯回放卡片
src/renderer/src/views/chat/components/ChatTimeline.vue      只读 toolResult 的 summary
src/renderer/src/views/chat/components/ActiveAgentBanner.vue 删除（顶部状态条整体移除）
```

## 八、后续可做

- 子运行 token/耗时展示（结果 JSON 已有扩展位）。
- 子运行结果的结构化 schema（不止文本 summary）。
- 主智能体无 @ 自主召唤的开关（当前提示词已允许，工具在即具备能力）。
