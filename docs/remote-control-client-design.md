# 远程聊天客户端・开发方案（收敛版）

## 范围

**做：**



* 服务端新增 `clients` 表，存 `client_id`、`client_name`、最后上线时间；

* 客户端 WS 连接时自动登记，同一账号同一设备只保留一行；

* 为后续「远端选择电脑聊天」留出数据基础。

**不做（本阶段明确排除）：**



* 远程 RPC；

* 远程文件树、编辑器、Git、终端、进程等桌面页面能力；

* 远程桌面 / 投屏；

* 控制端与执行端的角色拆分、权限开关、审计等。

之所以不需要这些，是因为聊天链路里的工具调用本来就是服务端下发、目标桌面本地执行的：Agent、工具、技能、MCP 不依赖控制端拥有桌面 UI 能力。控制端只需要「选设备 + 发消息 + 看事件」。

## 一、现状

服务端已具备的基础：



* `POST /conversations/:id/chat` 的 `clientId` 决定本轮工具在哪个客户端执行；

* `tool_call` / `skill_call` / MCP 帧通过 `/clients/ws` 下发给目标桌面，由桌面本地执行；

* 会话、工作空间、定时任务、待办、工具库、MCP 已按 `user_id + client_id` 隔离；

* 桌面连接后会通过 `client_inventory` 上报本机工具清单。

缺的只是设备登记：目前没有表保存「这个 clientId 叫什么」，桌面端也不上报名称。

## 二、链路



```
控制端（后续开发）
  → 选择目标电脑 clientId
  → POST /conversations/:id/chat  (clientId = 目标)
  → 服务端 Agent Loop
  → WS tool_call / skill_call / mcp
  → 目标桌面本地执行
  → 结果回传，SSE 继续推给控制端
```

控制端不执行工具，也不访问目标电脑的文件系统。

## 三、`clients` 表



```
CREATE TABLE clients (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id        BIGINT       NOT NULL,
  client_id      VARCHAR(128) NOT NULL,
  client_name    VARCHAR(128) NOT NULL DEFAULT '',
  last_online_at DATETIME     NULL,
  created_at     DATETIME     NOT NULL,
  updated_at     DATETIME     NOT NULL,
  UNIQUE KEY ux_client_user (user_id, client_id)
);
```

约定：



* 归属维度是 `user_id + client_id`，同一 clientId 在不同账号下互不影响；

* `client_id` 由桌面端本地生成，不是服务端签发；

* `client_name` 为空时表示还没上报名称，后续由桌面端补；

* `last_online_at` 只在建立 WS 连接时刷新；实时在线状态仍以 ClientHub 内存为准；

* 多设备重名允许，展示时可按 `client_name + clientId 前 8 位` 区分。

## 四、本阶段已实现的代码

服务端 `chengzi-agent-server`：



* `internal/model/client.go`：`clients` 模型；

* `internal/repository/client.go`：按连接登记 / 改名 / 按用户查询；

* `internal/repository/client_test.go`：空名称不覆盖、跨账号隔离等测试；

* `internal/database/database.go`：加入 AutoMigrate；

* `internal/svc/service_context.go`：注入 `ClientRepo`；

* `internal/handler/custom/chat_ws.go`：WS 建立后登记，支持可选 `clientName` 查询参数；

  名称缺失时保留库中已有值，不会把用户起好的名字冲成空串。

尚未做：真实数据库迁移要等下一次服务启动时 AutoMigrate 执行；控制端、列表接口、桌面端上报都还没做。

## 五、后续最小闭环（等范围确认后再做）



1. **桌面端上报名称**

* 在 `/clients/ws` 连接参数补 `clientName`（当前服务端已支持）；

* 名称默认 `os.hostname()`，设置页可改。

1. **设备列表接口**

* `GET /clients`：DB 记录 + ClientHub 在线状态合并；

* 返回 `clientId`、显示名、在线、最后在线。

1. **控制端**

* Web/PWA 复用 `chengzi-agent-server/web`；

* 设备列表 + 选目标 + 会话 + SSE 聊天；

* 所有请求带目标 `clientId`。

1. **两处必须修的路由隐患**（做控制端之前）

* `chatClientID` 目前在目标离线时会回退到「任意在线客户端」，可能把工具调用发到另一台电脑；必须改为目标离线即报错；

* `llmtunnel.pickClient` 对私网模型供应商也是任选一台在线客户端，应固定到本轮执行端。

## 六、能力边界



| 能力                        | 远程聊天是否可用 | 说明                    |
| ------------------------- | -------- | --------------------- |
| 聊天 / Agent / 上下文          | 可用       | 服务端执行，天然一致            |
| read/write/edit/shell 等工具 | 可用       | 目标桌面执行                |
| 技能、MCP                    | 可用       | 目标桌面执行                |
| 会话历史、工作空间、附件              | 可用       | 现有 API，按目标 clientId 取 |
| 定时任务                      | 可查看 / 管理 | 触发仍依赖目标桌面 runner      |
| 待办                        | 可查看 / 管理 | 提醒仍由目标桌面领取            |
| 文件树、编辑器、Git、终端、进程         | **不提供**  | 需要远程 RPC，本阶段不做        |
| 更新、托盘、系统弹窗                | 不接管      | 属于目标电脑本机行为            |

## 七、安全底线



* 目标 `clientId` 必须属于当前登录账号；跨账号直接拒绝；

* 目标离线时不允许新建会话或发送消息，只允许查看历史；

* 不做静默换机：目标离线就报错，绝不换到另一台在线客户端执行；

* 控制端不能伪装成执行端参与工具路由（等后续做控制端时再落实 `role=control`，本阶段不涉及）。

## 八、阶段



* **P0（当前）**：`clients` 表 + 连接登记，已完成。

* **P1**：桌面端上报名称、`GET /clients`、控制端设备列表。

* **P2**：控制端聊天页、目标在线校验、严格 clientId 路由。

* **P3**：可选的多设备体验优化（别名、最近使用排序）。

远程 RPC 和桌面页面能力的兼容，不在本方案范围内。