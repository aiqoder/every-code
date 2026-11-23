# 编辑器待办（Todo）设计方案

> 日期：2026-11-22（v8：整屏视图 + 左侧图标导航 + 服务端存储 + HTTP 60 秒轮询 + 重复待办 + **本地时间随轮询携带、服务端校验 1 天跨度**）
> 目标：在代码编辑器所在的浮窗里增加「待办」视图，可增删改查待办、到期提醒，并能把某条待办一键送到 AI 对话里执行。
> 本文件只做设计，不含实现。

## 1. 现状（决定方案形态的几件事）

| 事实 | 位置 | 对设计的影响 |
| --- | --- | --- |
| 「编辑器」不是常驻侧栏，是整屏浮窗 | `components/devedit/DevOverlay.vue`（338 行，`z-[90]`，Teleport 到 body） | 待办也放进这个浮窗，作为第三个视图 |
| 浮窗顶栏现在是「代码 / Git」文字分段切换 | `DevOverlay.vue` 内 `view: 'editor' \| 'git'` | 改为左侧竖向图标导航：代码、Git、待办（待办在 Git 下方） |
| 编辑器本身是「文件树 + 多标签 + CodeMirror」 | `CodeEditorPanel.vue`（1194 行） | 编辑器主体不改，只是整体向右让出 44px 图标栏 |
| 输入框有「外部填充」机制 | `ChatView.vue` 的 `composerSeed` / `composerSeedKey`，编辑器「添加到对话」已在用 | 「去处理」不需要新造通道，复用即可 |
| 服务端已有成熟的增删改查 + 分页范式 | `api/schedules.ts`、`api/conversations.ts`，`request` 自动带 `api_key` | 待办接口照这套写：`/todos`，分页返回 `{ list, total }` |
| 已有前端直连的 WS 通道 | `lib/clientSocket.ts` → `/clients/ws`，带 `clientId` | WS 只跑工具帧，不掺提醒；提醒走独立 HTTP 轮询，失败互不影响 |
| 已有「定时任务」体系 | `views/schedules/` + 服务端 `/schedules/*` | **不复用表**：那套会真的跑一次 AI。但它的「服务端存 + 客户端执行」结构可以照抄 |
| 主进程没有登录态 | 鉴权是渲染层的 `api_key`（`utils/request.ts`） | 服务端请求只能在渲染层发；主进程负责轮询节拍与弹系统通知 |
| 窗口默认开启后台节流 | `src/main/index.ts` 的 `webPreferences` 未设 `backgroundThrottling` | 渲染层的 `setInterval` 在窗口被遮挡/最小化时会被降频，**节拍不能只放渲染层** |

结论：**待办数据存服务端（MySQL，按用户隔离），到期提醒由客户端定时用 HTTP 领取**；主进程管节拍和通知，渲染层发请求。

## 2. 交互设计

### 2.1 入口：左侧竖向图标导航

把顶栏原来的 `[代码][Git]` 文字切换拿掉，改成浮窗最左侧一条竖向图标栏（宽 44px，通高、右侧一条分隔线），从上到下依次是：**代码 → Git → 待办**。待办图标带角标（逾期 + 今日到期的条数）。

```
┌──────────────────────────────────────────────────────────────────────┐
│ 📁 every-code   代码编辑器        🔍 搜索文件名…        返回对话 ✕      │
├──┬───────────────────────────────────────────────────────────────────┤
│⌨ │                                                                    │
│⑂ │  当前视图内容（代码 / Git / 待办），占满剩余区域                      │
│☑3│                                                                    │
│  │                                                                    │
└──┴───────────────────────────────────────────────────────────────────┘
   ↑ 左侧图标栏：代码 / Git / 待办（待办在 Git 下方）
```

图标栏细节：

- 单枚按钮 32×32，圆角 8，垂直排列、间距 8，顶部内边距 8。
- 激活态：`--ec-accent` 淡底 + 图标着色；未激活：`--ec-fg-muted`，hover 变 `--ec-fg`。
- 只有图标，文字靠 `title` 悬浮提示（「代码编辑器」「Git」「待办 ⌘⇧T」）。
- 角标只在有逾期 / 今日到期时出现（红色数字，>99 显示 `99+`），没有就完全不显示；数字来自服务端计数接口，不靠本地推算。
- 键盘：`⌘/Ctrl+⇧+T` 直接切到待办视图；`Esc` 仍是关闭浮窗（保持现有行为）。
- 打开浮窗时恢复上次停留的视图（`localStorage`，默认「代码」）。

### 2.2 待办视图：整屏两栏

既然是整屏，就按「左列表 + 右详情」来用宽度，而不是一根窄抽屉：

```
┌──┬─────────────────────────────┬────────────────────────────────────┐
│⌨ │ ＋ 写点什么…   [截止▾][提醒▾] │  修复登录超时       [完成][去处理] │
│⑂ │ ─────────────────────────── │ ────────────────────────────────── │
│☑3│ ⚠ 逾期 1                    │  标题  [修复登录超时             ]   │
│  │  ☐ 修复登录超时              │  备注  [线上偶发，怀疑 token 刷新…]  │
│  │    今天 18:00 · 提前30分     │  截止  [2026-11-22 18:00 ▾]         │
│  │ 今天                        │  提醒  [提前 30 分钟 ▾]             │
│  │  ☐ 补充 MCP 文档             │  优先级 [低][中][高]                │
│  │  ☐ 回归测试登录流程          │  重复  [每天 ▾]  下次 2026-11-23    │
│  │ 以后                        │  关联  @src/auth/token.ts:42  [＋]   │
│  │  ☐ 重构请求层               │  （未选中时显示本周统计与快捷键提示）  │
└──┴─────────────────────────────┴────────────────────────────────────┘
```

- 左栏固定 320–340px，可拖动分隔线调整（记住宽度，最小 260、最大 420）。
- 右栏是详情编辑区，**改动即保存**（300ms 防抖，`PUT /todos/{id}`），顶部显示「已保存 / 保存中 / 保存失败」；不做保存按钮，也不再弹编辑弹窗。
- 未选中条目时，右栏显示空状态：今日 N 条 / 逾期 M 条 + 「↑↓ 切换、空格完成、⌘↵ 去处理」提示。

列表分组（自上而下，组内按截止时间升序）：

| 分组 | 规则 | 视觉 |
| --- | --- | --- |
| 逾期 | `dueAt < now` 且未完成 | 红色左边条 + 相对时间「逾期 2 天」 |
| 今天 | 截止在今天之内 | 橙色时间胶囊 |
| 明天 / 本周 / 以后 | 按自然日切分 | 常规 |
| 无截止 | `dueAt == null` | 灰色 |
| 已完成 | 仅**不重复**的条目完成后进入；默认折叠，显示「已完成 N」 | 划掉 + 降低透明度 |

单条结构：复选框、标题、截止时间（+提醒提前量）、重复标记（如「↻ 每天」）、「去处理」按钮、更多菜单（复制 / 删除）。

行内操作：

- 勾选完成（不重复）→ 淡出落入「已完成」，弹 3 秒 undo toast（`useMessage`）；请求失败则回滚并提示。
- 勾选完成（重复）→ 不消失，滚动到下一次，条目上短暂显示「已进入下一次：明天 18:00」，同样可 undo 回滚。
- 删除 → 二次确认（`UiDialog`），服务端软删除，不做回收站界面。
- 已完成条目由服务端保留 90 天后清理（客户端不做定时清理）。
- 列表键盘：`↑/↓` 切换选中、`Space` 勾选、`⌘/Ctrl+↵` 去处理。

### 2.3 添加

左栏顶部常驻快速添加行：

```
[ ＋ 写点什么…                    ] [截止 ▾] [提醒 ▾] [添加]
```

- `Enter` 即创建；标题为空不建。
- 「截止」快捷项：今天 18:00 / 明天 9:00 / 本周五 / 自定义（日期 + 时间）。
- 「提醒」：准时 / 提前 5 分钟 / 15 分钟 / 30 分钟 / 1 小时 / 1 天 / 不提醒；默认「提前 30 分钟」。
- 创建成功后：条目进入对应分组，输入框清空并保持聚焦（连续录入）；不自动跳到右栏，避免打断录入。
- 备注、优先级、关联文件、**重复规则**不占快速添加路径，点条目后在右栏补（默认不重复）。

从编辑器带上下文新建：标签页右键或选区浮条加一项「为此处建待办」，自动带上 `rel` 和行号（P1）。

### 2.4 去处理：把待办带进对话

条目上和右栏顶部各有一个「去处理」按钮（不是「发送」），行为只有一种：

1. 关闭浮窗，回到会话页。
2. 把待办文本填进输入框（`composerSeed`），关联代码同时生成 `EditorContextBlock` 引用条，光标聚焦到输入框末尾。
3. 由用户自己确认并按回车发送——**不做直接发送**，避免误触发 AI 改代码。

生成的文本模板：

```
待办：修复登录超时
截止：2026-11-22 18:00（今天）
备注：线上偶发，怀疑 token 刷新竞态

请帮我完成这件事。先给方案和改动点，我确认后再改代码。
```

代码引用走现有 `add-context` 同一套渲染（`@相对路径:行号` 胶囊，可单独删除）。

带入后服务端记录 `sent_at`，条目上显示「已带入对话」小标记；**不自动标记完成**，由用户勾选。

### 2.5 设置（左栏底部一行小字入口）

- 通知开关（系统通知整体开关）。
- 是否使用 Dock 角标。
- 默认提醒提前量（默认 30 分钟）。

多端提醒不需要设置：该账号所有在线设备都会各自提醒。

### 2.6 重复规则

右栏「重复」下拉，五个选项：

| 选项 | 语义 | 需要的附加参数 |
| --- | --- | --- |
| 不重复（默认） | 完成后进入已完成 | 无 |
| 每天 | 每天同一时刻 | 无 |
| 工作日 | 周一至周五同一时刻 | 无 |
| 每周 | 选中的星期几，可多选 | `weekdays=[1..7]`（1=周一，与 `shared/schedule.ts` 一致） |
| 每月 | 每月固定几号 | `monthDay=1..31` |

约定：

- 「截止」给出的是**本次**到期时刻；重复只决定完成后下一次是什么时候，不改时区。
- 重复按**本地墙钟时间**算（每天 18:00 就是本地 18:00）。勾选完成或轮询时，客户端把本地时间 `clientNow` 和时区偏移 `tzOffset` 一起带给服务端，服务端以此计算「第一个晚于 `clientNow` 的下一次」。
- **跨度限制**：`clientNow` 与服务器时间（`serverNow`）的差不能超过 **1 天**。在这个范围内以客户端为准（容忍时区差和分钟级漂移）；超出说明本机时钟被改或被伪造，服务端忽略 `clientNow`，改用 `serverNow` 计算，并在响应里带 `timeSource: server`，客户端只提示一句「本机时间偏差较大，已按服务器时间计算」。
- 月底边界：每月 29/30/31 号遇到小月时取当月最后一天（2 月同理），不跳过该月。
- 改「截止」或改「重复规则」立即重算下一次，不保留旧的下一次。
- 重复条目没有「已完成」终态；右栏显示「上次完成：2026-11-21 18:05」。删除即整条删除。
- undo：把 `dueAt` 改回上一次、清空 `lastDoneAt`，一次 `PUT` 完成。

## 3. 服务端数据与接口

### 3.1 表结构（MySQL）

```sql
CREATE TABLE todo_item (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  todo_id       VARCHAR(64)  NOT NULL,           -- 客户端生成的业务 id，幂等用
  user_id       BIGINT       NOT NULL,
  client_id     VARCHAR(64)  NOT NULL DEFAULT '', -- 创建设备，仅作来源标记
  workspace     VARCHAR(512) NOT NULL DEFAULT '', -- 关联目录绝对路径
  title         VARCHAR(255) NOT NULL,
  note          TEXT,
  done          TINYINT      NOT NULL DEFAULT 0,  -- 重复待办恒为 0
  done_at       DATETIME     NULL,
  due_at        DATETIME     NULL,                -- 本次到期时刻；重复待办即下一次
  remind_before INT          NOT NULL DEFAULT 30, -- 分钟，-1=不提醒
  repeat_type   TINYINT      NOT NULL DEFAULT 0,   -- 0 不重复 1 每天 2 工作日 3 每周 4 每月
  repeat_weekdays JSON       NULL,                 -- [1..7]，repeat_type=3 时用
  repeat_month_day TINYINT   NULL,                 -- 1..31，repeat_type=4 时用
  last_done_at  DATETIME     NULL,                 -- 重复条目上一次完成的时间
  priority      TINYINT      NOT NULL DEFAULT 1,   -- 0 低 1 中 2 高
  refs          JSON         NULL,                 -- [{ rel, line }]
  sent_at       DATETIME     NULL,
  deleted       TINYINT      NOT NULL DEFAULT 0,
  created_at    DATETIME     NOT NULL,
  updated_at    DATETIME     NOT NULL,
  UNIQUE KEY uk_todo (user_id, todo_id),
  KEY idx_due (user_id, deleted, done, due_at),
  KEY idx_list (user_id, deleted, done, due_at, id)
);

-- 提醒按「设备 + 这一次到期时刻」记录：多端各提醒一次，同一端的同一轮只提醒一次
CREATE TABLE todo_remind_log (
  id             BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id        BIGINT      NOT NULL,
  todo_id        VARCHAR(64) NOT NULL,
  occurrence_at  DATETIME    NOT NULL, -- 这一轮对应的 due_at；重复待办下一轮是新行
  client_id      VARCHAR(64) NOT NULL,
  reminded_at    DATETIME    NOT NULL,
  UNIQUE KEY uk_device (user_id, todo_id, occurrence_at, client_id),
  KEY idx_client (user_id, client_id, reminded_at)
);
```

- `user_id` 从 `api_key` 解析，客户端不传。
- 统一软删除（`deleted=1`），列表默认过滤。
- 时间一律存 UTC，接口用 ISO 字符串收发，展示按本地时区。
- **提醒不去重到单台**：`todo_remind_log` 的粒度是 `(todo_id, occurrence_at, client_id)`，A 设备提醒过不影响 B 设备；重复待办进入下一轮后 `occurrence_at` 变化，提醒自然会重新触发。

### 3.2 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/todos` | 分页列表，参数 `page/pageSize/status(done\|open)/workspaceId`；返回 `{ list, total }`，按 `done` 升序、`due_at` 升序（空截止排最后） |
| GET | `/todos/counts` | 角标计数：`{ overdue, today }`，供图标栏与 Dock 角标，避免拉全量 |
| POST | `/todos` | 创建；带 `todo_id` 做幂等（弱网重试不会重复建） |
| PUT | `/todos/{todoId}` | 局部更新（标题 / 备注 / 截止 / 提醒 / 重复规则 / 优先级 / refs / sent_at）。`done=true` 时额外带 `clientNow` + `tzOffset`：不重复→置完成；重复→按本地时间算下一次并更新 `due_at`、`last_done_at`，返回新条目 + `completedOccurrence` 供 undo。`clientNow` 与 `serverNow` 相差超过 1 天时以服务器时间计算，并回 `timeSource: server` |
| POST | `/todos/delete` | 批量软删除 `{ ids }` |
| POST | `/todos/reminders/claim` | 轮询领提醒：入参 `{ clientId, clientNow, tzOffset }`，用客户端本地时间判断「已到期」（同一套 1 天跨度校验，超出则用 `serverNow`），返回本设备这一轮还没提醒过的未完成待办（含 `occurrenceAt`），并按 `(todo_id, occurrence_at, client_id)` 写日志。多端各自领取，各自弹 |
| POST | `/todos/reminders/ack` | 通知是否真的弹出来了：`{ entries: [{ id, occurrenceAt }], clientId, ok }`；`ok=false` 删除本设备这一轮的日志行，下一拍重试 |

所有响应沿用 `{ code, msg, data }` 包装，`request.ts` 已统一解包与报错。

### 3.3 客户端类型与纯函数

`src/shared/todo.ts`（渲染层与测试共用）：

```ts
export interface TodoRef { rel: string; line?: number }

export type TodoPriority = 'low' | 'normal' | 'high'

export type RepeatType = 'none' | 'daily' | 'workday' | 'weekly' | 'monthly'

export interface RepeatRule {
  type: RepeatType
  weekdays: number[]         // 1=周一 … 7=周日，type='weekly' 时用
  monthDay: number | null    // 1..31，type='monthly' 时用
}

export interface TodoItem {
  id: string                 // 服务端 todo_id
  title: string
  note: string
  done: boolean              // 重复待办恒为 false
  doneAt: string | null
  dueAt: string | null       // 本次（下一次）到期时刻
  remindBefore: number       // 分钟；-1 = 不提醒
  repeat: RepeatRule
  lastDoneAt: string | null  // 重复条目上次完成的时间
  priority: TodoPriority
  workspace: string
  refs: TodoRef[]
  sentAt: string | null
  createdAt: string
  updatedAt: string
}
```

纯函数（全部有单测）：`groupTodos(items, now)`、`formatDue(dueAt, now)`、`isOverdue(item, now)`、`remindAtOf(item)`、`nextOccurrence(rule, from, after)`、`repeatLabel(rule)`、`normalizeTodo(raw)`（脏数据兜底）、`todoPrompt(item)`（生成「去处理」用的文本）。

`nextOccurrence` 规则：从 `from`（当前到期时刻）起按规则逐轮推进，返回第一个 `> after`（`clientNow`）的时刻；小月取当月最后一天；每天/工作日/每周/每月共用同一实现，客户端做乐观预览、服务端为准。

时间一律以 `clientNow`（本地墙钟）+ `tzOffset` 计算：服务端把 `clientNow` 与 `serverNow` 比对，偏差不超过 1 天时信客户端，超过时用 `serverNow` 并把 `timeSource` 回给客户端。

### 3.4 离线与缓存

- `todoStore` 内存里保存最近一次成功拉到的列表；写入 `localStorage`（key 含 userId）作为**只读快照**，断网时能看、能标记「离线」。
- 写操作失败：回滚乐观更新 + toast 提示，输入框内容保留。**不做离线写队列**（多端合并冲突的复杂度不值当）。
- 恢复网络或窗口 focus 时全量刷新一次列表与计数，顺手补一次提醒轮询。

## 4. 提醒链路：客户端 HTTP 轮询（60 秒）

服务端只负责「按设备发放」，什么时候查由客户端决定。

```
主进程 ticker（每 60s，不受页面节流影响；首拍随机抖动 0–800ms）
  └─ IPC todo:poll 通知渲染层「该查了」
      └─ 渲染层 POST /todos/reminders/claim（带 clientId / clientNow / tzOffset）
          ├─ 返回 []：无事发生
          └─ 返回若干条：服务端已写入「本设备的」提醒日志
              └─ IPC todo:notify → 主进程 Electron Notification
                  └─ 点击 → 主窗口 show + focus → todo:open → 切到待办视图并选中该条
```

关键取舍：

- **节拍放主进程**：窗口默认开着 `backgroundThrottling`，最小化/被遮挡时渲染层的 `setInterval` 会被 macOS 降频，60 秒的节拍在后台可能拖到几分钟。主进程 `setInterval` 不受影响，它只发一个 IPC，请求仍由带 `api_key` 的渲染层发出。
- **间隔固定 60 秒**：常量 `TODO_POLL_MS = 60_000`，不暴露给用户设置。提醒精度到分钟即可，每台在线设备每分钟一次轻查询，服务端压力可忽略。
- **本地时间是唯一时间口径**：每次 claim 都带 `clientNow`（本地墙钟）和 `tzOffset`，服务端用它判断「到点没有」——用户在东八区设「每天 9:00」，人在伦敦时也按当地时间 9:00 提醒。两者相差超过 1 天视为时钟异常，改用服务器时间并回 `timeSource: server`。
- **多端同时提醒**：这是明确的产品选择——待办是账号级的，谁在线谁就该被提醒。服务端的 `todo_remind_log` 按 `(todo_id, occurrence_at, client_id)` 记录，A 电脑弹过不影响 B 电脑，**不做跨设备抢占**。
- **单设备内不重复**：同一台设备靠日志行保证同一条待办只弹一次；设备重装（`clientId` 变）会重新提醒一次，属于可接受的代价。
- **重复待办按「轮」提醒**：日志键带上 `occurrence_at`（这一轮的 due_at）。完成后服务端把 `due_at` 推到下一轮，`occurrence_at` 变了，本设备下一轮会再提醒；未完成就一直是同一轮，不会每分钟重复打扰。
- **首拍抖动**：ticker 启动时随机延迟 0–800ms 再进入 60 秒节奏，避免多台设备同一秒一起打服务端。
- **空转保护**：同一时刻只允许一个 claim 在飞；上一次没回来就跳过这一拍，不排队堆积。启动、窗口 focus、改完待办后再各补一次即时查询。
- **失败补偿**：领取成功但通知没弹出来（权限被拒、发送异常）时，回报 `POST /todos/reminders/ack`（`{ entries, clientId, ok: false }`），删掉本设备这一轮的日志行，下一拍重试；连续失败 3 次则不再重试，留到下次启动补发。
- **补发**：应用启动后第一次轮询会把「已过期、本设备从未提醒过」的条目一次返回，客户端合并成一条通知（「你有 N 条待办已到期」），不逐条轰炸。
- **Dock 角标**：`/todos/counts` 的 `overdue` 数，经 IPC 交给主进程 `app.dock.setBadge()`，归零时清空（macOS）。
- **降级**：系统通知权限被拒或发送失败，用应用内 toast 兜底；设置里可整体关闭通知。

明确边界：**应用没运行时不会轮询，也就不会弹通知**；这些待办会在下次启动的第一次轮询里补发。不做开机自启、不做后台独立进程、不做系统日历集成、不引入 WS 提醒帧。

## 5. 「去处理」的接线

- `DevOverlay` 新增 emit：`fill-chat: [{ text: string; refs: TodoRef[] }]`（只有「填入」一种语义，不再有 `direct`）。
- `ChatView` 已有的 `onDevAddContext` 旁边加 `onTodoFill`：`composerSeed = text`，`composerSeedKey++`，关闭浮窗，`composerRef.focus()`。**不调用 `send`**，发送动作始终由用户按回车完成。
- `refs` 非空时同时 `composerContexts.push(...)`，与编辑器选区共用一套引用条渲染。

## 6. 组件与文件清单

新增：

| 文件 | 职责 |
| --- | --- |
| `src/shared/todo.ts` | 类型 + 分组 / 提醒 / 格式化 / 提示词纯函数 |
| `src/renderer/src/api/todos.ts` | `/todos` 系列接口封装 + 字段归一（照 `api/schedules.ts`） |
| `src/renderer/src/stores/todoStore.ts` | Pinia：列表、分组、计数、乐观更新、离线快照、刷新 |
| `src/renderer/src/lib/todoReminder.ts` | 响应主进程 `todo:poll` 节拍、发 claim / ack 请求、转 IPC、失败重试上限 |
| `components/devedit/DevRail.vue` | 左侧竖向图标导航（代码 / Git / 待办 + 角标） |
| `components/todo/TodoView.vue` | 整屏待办视图：左列表 + 右详情，可拖动分隔线 |
| `components/todo/TodoListPane.vue` / `TodoRow.vue` | 快速添加、分组列表、单条与行内操作 |
| `components/todo/TodoDetailPane.vue` | 右侧详情编辑（标题 / 备注 / 截止 / 提醒 / 重复 / 优先级 / 关联文件 / 操作） |
| `components/todo/TodoRepeatPicker.vue` | 重复规则选择（每天 / 工作日 / 每周多选 / 每月日期，带「下次」预览） |
| `components/todo/TodoTimePicker.vue` | 日期 + 时间选择（复用 `useAnchoredPop`） |
| `src/main/todo/ticker.ts` | 主进程 60s 节拍（不随页面节流，首拍抖动 0–800ms），向渲染层发 `todo:poll`；启动/focus 时补一次 |
| `src/main/todo/notify.ts` | 收 IPC → Electron Notification → 点击回传事件；Dock 角标 |

改动：

| 文件 | 改动 |
| --- | --- |
| `DevOverlay.vue` | 顶栏去掉文字分段切换，左侧引入 `DevRail`；`view` 增加 `'todo'`；`send-to-chat` 透传；允许无目录进入待办 |
| `ChatView.vue` | `openDevOverlay` 放宽（待办入口不要求目录）；新增 `onTodoSend`；接收 `todo:open` |
| `CodeEditorPanel.vue` | 标签页右键 / 选区浮条加「为此处建待办」（P1） |
| `src/main/index.ts` | 注册 `todo:notify` / `todo:badge` IPC，启动 `todo/ticker` |
| `src/preload/index.ts` / `index.d.ts` | `api.todo`（poll 事件 / notify / ack / badge / onOpen） |
| `AppLayout.vue` | 登录态变化时刷新待办与计数；启动时接一次补发提醒 |

样式全部走现有 `--ec-*` token，按钮 / 弹窗 / 选择器复用 `UiButton`、`UiDialog`、`UiMenu`、`UiSelect`，不引入新 UI 库。

## 7. 测试

沿用现有 `tests/*.mjs` 风格：

- `tests/todo-group.test.mjs`：逾期 / 今天 / 本周 / 以后 / 无截止边界，跨月、跨年、23:59、时区构造。
- `tests/todo-repeat.test.mjs`：`nextOccurrence` 四种规则的正常推进、错过多个周期只取最近未来、31 号在小月取月末、2 月闰年、每周多选、跨年、DST 边界。
- `tests/todo-time.test.mjs`：`clientNow` 与 `serverNow` 差值 0 / ±23h / ±24h 边界，超 1 天回退服务器时间，`tzOffset` 跨时区（东八区 + 西五区）判定。
- `tests/todo-remind.test.mjs`：`remind_at` 计算各档、按设备日志幂等（同一 clientId 重复领取不再返回）、不提醒、汇总文案。
- `tests/todo-api.test.mjs`：服务端 VO → `TodoItem` 的字段归一（脏字段、空 due、refs 非法 JSON）、幂等 `todo_id`、分页合并。
- 后端（如仓库内）：`reminders/claim` 对同一 `(todo, clientId)` 幂等、`ack` 回滚只删本设备日志、软删除过滤、跨用户越权拒绝。

## 8. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 后端未同步排期，P0 被卡住 | P0 只依赖 `CRUD + reminders/claim`，接口面极小；后端联调前用本地 mock 跑通 UI |
| 同一设备重复弹提醒 | `todo_remind_log` 在 `(todo_id, occurrence_at, client_id)` 上唯一；claim 插入冲突即跳过 |
| 重复待办滚动算错（月底/闰年/跨年） | `nextOccurrence` 独立纯函数 + 单测覆盖边界；服务端为准，客户端只做乐观预览，以服务端返回覆盖 |
| 客户端时钟被改 / 时区填错导致乱提醒 | 每次请求带 `clientNow` + `tzOffset`，服务端校验与 `serverNow` 的跨度不超过 1 天，超出改用服务器时间并注明 `timeSource` |
| 跨夏令时的下一次偏 1 小时 | 下一次写入后按新的 `tzOffset` 重算展示；跨 DST 的一次偏差可接受，用户可改「截止」纠正 |
| 长时间未完成导致「欠了很多轮」 | 只保留当前一轮：完成后跳最近未来，不补生成历史轮次；逾期也只提醒一次 |
| 弱网重复创建 | `todo_id` 客户端生成 + 服务端唯一键幂等 |
| 并发编辑互相覆盖 | 局部字段更新 + `updated_at` 最后写胜出；面板 `focus` 时全量刷新，冲突时保留本地未提交字段 |
| 断网时看不到数据 | `localStorage` 只读快照 + 「离线」标识；不做离线写队列 |
| 图标栏挤压编辑区 | 固定 44px，`CodeEditorPanel` 内部全是 flex/`min-w-0`，只需父容器让位 |
| 待办视图依赖目录才能打开 | `openDevOverlay` 支持 `todo` 目标，不校验 `workspace` |
| 窗口在后台导致轮询被降频 | 节拍放主进程 `setInterval`，渲染层只负责发请求；macOS 不需要关 `backgroundThrottling` |
| 轮询打爆服务端 | 查询走 `idx_due` 覆盖索引 + `LIMIT 20`，单次毫秒级；客户端单飞（上一发未回不发下一发）+ 首拍抖动；每台设备 1 次/分钟 |
| 60 秒轮询耗电 / 断网时刷错误弹窗 | 断网期间静默失败、不触发全局网络错误弹窗，恢复后自动继续；间隔固定，不做自适应设置 |
| 领取了但没弹出来（通知权限/异常） | `reminders/ack ok=false` 删除本设备日志行，下一拍重试，最多 3 次 |
| 提醒打扰 | 合并汇总、单条只提醒一次、设置里可整体关闭 |
| 应用关闭期间到期 | 上线时补发汇总；明确这是限制 |

## 9. 分期

**P0（本期）**：左侧图标导航 + 整屏待办视图 + 服务端 CRUD + 角标计数 + 截止与提醒设置 + **重复待办（每天 / 工作日 / 每周 / 每月 + 完成滚动）** + 主进程节拍的 60s HTTP 轮询（`reminders/claim`）+ 系统通知与 Dock 角标 + 「去处理」填入输入框 + 本地时间校验 + 五组测试。

**P1**：自然语言时间、按目录过滤、编辑器右键建待办、完成历史记录、把 AI 的 `TodoWriterCard` 计划一键转成待办。

**P2**：团队共享清单、与飞书任务双向同步。

**不做**：离线写队列、后台常驻进程、开机自启、系统日历同步、AI 回复自动勾选完成。

## 10. 待确认

已确认（2026-11-22）：

- 待办为整屏视图；代码 / Git / 待办改为左侧竖向图标导航，待办在 Git 下方。
- 数据存服务端。
- 提醒走 HTTP 轮询，间隔固定 60 秒（常量 `TODO_POLL_MS = 60_000`，不做用户设置）。
- 默认提前 30 分钟提醒。
- 多端同时提醒：每台在线设备各弹一次，不跨设备抢占。
- 「去处理」只填入输入框，由用户回车发送。
- 支持重复待办：每天 / 工作日 / 每周（多选）/ 每月；完成后滚动到下一次。
- **时间口径**：客户端每次轮询与完成提交都携带 `clientNow` + `tzOffset`；与服务器时间差超过 1 天时以服务器时间为准，并回 `timeSource: server`。

实现前需要你确认两个约定（都可以按推荐默认走）：

1. **「每月 31 号」遇到小月**：A 取当月最后一天（推荐，2 月也不会缺）；B 跳过该月。
2. **错过多轮（一直没完成）**：A 完成后只跳到最近的一个未来时间，不补历史轮次（推荐）；B 每缺一轮生成一条历史记录。
