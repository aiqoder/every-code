# 代码地图（Code Map）功能设计

> 版本：v1 草案 · 2026-11-20
> 涉及仓库：`chengzi-agent-server`（go-zero + GORM + Vue3/Element Plus 控制台）、`every-code`（Every Buddy 桌面端）
> 配套 UI 原型：`docs/code-map-ui.html`（浏览器直接打开，示例数据）

## 1. 一句话定义

代码地图是一张**由 AI 在开发过程中持续维护的有向逻辑图**：节点是代码符号（文件 + 函数/方法），边是「谁调用谁、这段链路在做什么」。它同时服务两类读者：

- **AI**：改代码前先查地图定位影响面，改完后回写地图，形成闭环；
- **人**：在页面上搜索业务语义 → 定位符号 → 看上下游链路 → 一键把「位置 + 上下文 + 修改诉求」交给 AI。

它不是静态分析的调用图（那类图只有语法关系、没有业务语义），而是**语义级的逻辑线路图**，粒度由 AI 把握：只记有业务意义的链路，不逐行翻译代码。

## 2. 核心概念与 ID 规范

### 2.1 四个字段就是一条「边」

用户提出的四字段本质是图的边记录：

| 概念字段 | 含义 | 示例 |
| --- | --- | --- |
| id | 源符号（链路起点） | `src/main/java/com/x/StringUtil.java#isEmpty` |
| target_id | 目标符号（链路终点） | `src/main/java/com/x/UserService.java#UserService.check` |
| 代码说明 | 这条链路的业务语义 | 「校验用户名非空，空则抛出参数异常」 |
| 所属目录 | 符号所在项目的根目录 | `/Users/ttw/Documents/ygcz/chengzi-agent-server` |

**节点不需要单独建表**：节点 = 边中出现过的所有 id / target_id 去重。约定 `target_id` 为空串的记录表示「节点自身的说明」（AI 给某个符号写的一句话职责描述），这样单表同时承载节点说明与边，完全保留四字段心智。

### 2.2 符号 ID 书写规范（AI 与人共同遵守）

```
<相对路径>#<符号名>
```

- 路径相对于「所属目录」，一律 `/` 分隔，不带 `./` 前缀，大小写敏感；
- 函数：`internal/logic/chat/send.go#Send`；
- 类方法：`src/.../UserService.java#UserService.check`（类名.方法名，避免同名方法歧义）；
- 重载/同名：可追加签名 `#UserService.check(int,String)`，不强求，AI 保证同目录内可区分即可；
- 文件/模块级粗粒度节点：只写路径不带 `#`，如 `internal/repository`（用于冷启动时的粗地图）；
- 路由入口：`api/chengzi.api#POST /api/chat`；
- 外部依赖（可选，P2）：`ext:gorm.DB#Create`、`http:POST /api/xxx`，前端虚线渲染。

**唯一性范围**：`用户 + 客户端 + 工作空间 + 所属目录` 内，`(id, target_id)` 唯一。服务端只做 trim、路径分隔符归一化，不校验语法——格式是约定不是约束，避免 AI 写图被格式错误卡死。

### 2.3 归属与隔离

沿用工作空间现有口径：地图数据按 `user_id + client_id + workspace_id` 隔离，`所属目录` 对应空间下登记的本机目录（`workspace_directories`）。一个空间挂多个目录（如前端仓 + 后端仓）时，各目录的图独立存储，查询可按空间合并展示。**P1 只做目录内链路；跨目录边（前端调后端接口）放 P2。**

## 3. 数据模型（GORM，对齐现有风格）

新增 `internal/model/codemap.go`，单表 `code_map_edges`。长字符串唯一性用 sha256 哈希承担，与 `workspace_directories.path_hash` 同一套路，规避 MySQL 索引长度限制：

```go
// CodeMapEdge 代码地图边记录。target_id 为空表示 source 节点自身的说明。
// 归属口径与 Workspace 一致：user_id + client_id + workspace_id。
type CodeMapEdge struct {
    ID          uint64 `gorm:"primaryKey;autoIncrement" json:"id"`
    UserID      uint64 `gorm:"not null;uniqueIndex:ux_codemap_edge,priority:1" json:"userId"`
    ClientID    string `gorm:"size:128;not null;default:'';uniqueIndex:ux_codemap_edge,priority:2" json:"clientId"`
    WorkspaceID uint64 `gorm:"not null;uniqueIndex:ux_codemap_edge,priority:3;index" json:"workspaceId"`
    // Dir 所属目录（本机项目根路径）；DirHash = sha256(Dir)。
    Dir     string `gorm:"size:1024;not null" json:"dir"`
    DirHash string `gorm:"size:64;not null;uniqueIndex:ux_codemap_edge,priority:4;index" json:"dirHash"`
    // SourceID 即概念中的 id；TargetID 为空串时表示节点说明记录。
    SourceID string `gorm:"size:512;not null" json:"sourceId"`
    TargetID string `gorm:"size:512;not null;default:''" json:"targetId"`
    // EdgeHash = sha256(SourceID + "\x00" + TargetID)，承担边唯一性。
    EdgeHash string `gorm:"size:64;not null;uniqueIndex:ux_codemap_edge,priority:5" json:"edgeHash"`
    // Description 代码说明：一句话业务语义，不重复函数名。
    Description string `gorm:"size:2048;not null;default:''" json:"description"`
    // EdgeType call(默认)/route/data/impl/note；note 即节点说明。
    EdgeType string `gorm:"size:32;not null;default:'call'" json:"edgeType"`
    // Origin ai / manual，人工在页面上改过的边标 manual，AI 回写时覆盖并改回 ai。
    Origin    string          `gorm:"size:16;not null;default:'ai'" json:"origin"`
    CreatedAt timex.LocalTime `json:"createdAt"`
    UpdatedAt timex.LocalTime `json:"updatedAt"`
}

func (CodeMapEdge) TableName() string { return "code_map_edges" }
```

要点：

- **upsert 幂等**：按唯一键 `ON CONFLICT DO UPDATE`（GORM `clause.OnConflict`），AI 重复提交同一条边只更新说明与时间，不产生重复行。
- **不做硬删除语义之外的状态机**：文件删除/重命名由 AI 调 prune 接口按 `source_id` 前缀清理；悬空 target（指向已不存在的符号）不物理删除，UI 标虚线提示，留给 AI 自愈。
- `EdgeType` 与 `Origin` 是四字段之外仅有的两个业务扩展，均带默认值，AI 可以不填。
- 迁移：加入 `internal/model/migration.go` 的 AutoMigrate 列表；MySQL 注意 TEXT 不带默认值（本项目已踩过的坑，此处全部用 varchar 规避）。

## 4. API 设计（/api 前缀，Auth 中间件，go-zero 风格）

新增 `internal/handler/codemap/`、`internal/logic/codemap/`、`internal/repository/codemap.go`，路由注册进 `routes_custom.go`（或 .api 生成，与现有 workspace 一致）。

| 方法 | 路径 | 用途 | 关键参数 |
| --- | --- | --- | --- |
| GET | `/api/code-map/dirs` | 目录列表 + 节点/边计数 | `workspaceId` |
| GET | `/api/code-map/search` | 符号/说明模糊搜索 | `workspaceId, dir?, q, limit=20` |
| GET | `/api/code-map/graph` | 取子图（UI 与 AI 共用） | `workspaceId, dir, root?, depth=2, direction=both\|up\|down` |
| GET | `/api/code-map/edges` | 某符号的边明细 | `workspaceId, dir, symbolId` |
| POST | `/api/code-map/edges:batch` | 批量 upsert（AI 回写主入口） | body: `{dir, edges:[{sourceId,targetId,description,edgeType?}]}` |
| POST | `/api/code-map/prune` | 按源前缀清理（文件删/改名） | `{dir, sourcePrefix}` |
| GET | `/api/code-map/stats` | 健康度：悬空 target、孤儿节点、陈旧边 | `workspaceId, dir` |

约定：

- `graph` 不传 `root` 返回该目录全图（节点数上限 500，超出提示按模块收窄）；传 `root` 时按 `direction` 做 BFS 取 `depth` 层邻域。返回 `{nodes:[{id,dir,path,symbol,description,inDegree,outDegree,updatedAt}], edges:[{sourceId,targetId,description,edgeType,origin,updatedAt}]}`。
- `search` 对 `source_id`、`description` 做 LIKE（P1 足够；数据量大再上全文索引），节点说明记录（note）优先返回。
- `edges:batch` 单次上限 200 条，超限报错让 AI 分批；返回 `{upserted, pruned?}` 计数。
- 鉴权复用现有 JWT；所有读写都校验 `workspaceId` 归属当前 `user_id + client_id`，与 workspace handler 同一套守卫。
- AI 与 UI 走同一组接口，没有私有通道——人在页面上看到的，就是 AI 查到的。

## 5. AI 如何构建与维护地图（闭环机制）

地图的价值取决于新鲜度，所以维护必须**内嵌进 coding agent 的工作流**，靠技能规则 + 专用工具保证，而不是指望模型自觉。

### 5.1 客户端新增两个内置工具

放 `src/main/loop/tool/builtin/tools/`，实现放 `lib/codemap.ts`，随主进程编译：

- **`code_map_query`**：参数 `q?`（语义搜索）或 `root? + depth? + direction?`（取邻域），返回紧凑文本/JSON。AI 用它回答「这个逻辑在哪、谁调它、它调谁」。
- **`code_map_update`**：参数 `edges[]`（批量 upsert）+ `prunePrefix?`。AI 改完代码后回写。

实现上调用第 4 节 API。`ToolRunContext` 目前只有本机 `workspace` 路径，需要宿主扩展注入服务端地址、登录 token、`workspaceId`、`clientId`（主进程已持有这些会话态，见 `loop/proxy.ts` 一线），`dir` 默认取 ctx.workspace。

### 5.2 服务端下发 code-map 技能（硬规则）

加入内置 coding agent 的技能/提示词（`skills/skill-library` 体系），核心规则：

1. **改前必查**：接到修改任务，先 `code_map_query` 定位目标符号与上下游，把影响面写进计划；地图为空时退回 grep/read，并顺手把摸清的链路补进地图（渐进建图）。
2. **改后必写**：同一任务内，新增/变更/删除的链路必须 `code_map_update` 回写；删文件/重命名先 `prune` 再写新边。任务结束前自检「本次改动涉及的边是否都已更新」。
3. **说明写法**：一句话业务语义（「校验登录态，未登录返回 401」），禁止复述函数名（「调用 isEmpty」无效）；节点说明（note）写职责，边说明写链路语义。
4. **粒度**：只记有业务意义的符号与链路；工具函数、纯 getter 不入图，除非被多处依赖且易改错。
5. **自愈**：查询时发现说明与实际代码不符，当场修正回写，不另开任务。

### 5.3 冷启动（存量项目建图）

用户对 agent 说「给这个目录建代码地图」：

1. find 摸清目录结构，识别入口（路由注册、main、handler、页面组件）；
2. 从入口逐层 read/grep 追链路，按模块分批 `code_map_update`（每批 ≤200 条）；
3. 先粗后细：第一遍可只建「模块级」粗图，后续开发任务中逐步细化到函数级；
4. 大仓不追求一次建全，地图覆盖率随开发自然增长。

### 5.4 一致性兜底

- 边带 `updatedAt`，UI 健康面板标出陈旧边（如 30 天未更新且所在文件近期有 git 变更——P2 接 git diff）；
- 悬空 target 虚线展示，AI 下次触及时自愈；
- P3 可选：tree-sitter/LSP 抽真实调用关系与地图比对，标「疑似失真」，人工/AI 复核。

## 6. UI 设计（控制台新页「代码地图」）

路由 `/console/code-map`，挂 `ConsoleLayout`，Element Plus 组件体系；顶部复用现有工作空间切换。桌面端 P2 内嵌同一页面（webview 或复用组件）。

### 6.1 三栏布局

```
┌──────────┬────────────────────────────────────┬──────────────┐
│ 左 260px │ 中：工具栏 + 关系图画布              │ 右 320px     │
│ 空间/目录 │  [方向▾][深度▾][图/列表][刷新]       │ 节点详情      │
│ 搜索框    │                                    │ 上游/下游列表 │
│ 搜索结果  │   ●────▶●────▶●                    │ 代码说明(可编)│
│ 健康入口  │        └──▶●                       │ [让 AI 修改]  │
└──────────┴────────────────────────────────────┴──────────────┘
```

### 6.2 左栏：找得到

- **目录列表**：空间下各所属目录 + 节点数，单选切换；
- **搜索**：输入符号名或业务语义（如「登录校验」），结果按目录分组，显示符号 + 说明摘要，点击 → 图中定位居中 + 脉冲高亮 + 右栏出详情；
- **健康入口**：悬空 target / 陈旧边计数徽标，点开清单可逐条定位。

### 6.3 中栏：看得清

- **图视图**（推荐 AntV G6 5.x，Apache-2.0 免费；canvas 渲染千节点不卡，dagre 分层布局天然适合调用链，combo 可按模块分组。备选 vue-flow：DOM 节点定制灵活但大图性能差；ECharts graph：交互定制弱）：
  - 节点：圆角矩形，上行符号名、下行文件路径小字；按顶层模块着色（handler 蓝 / logic 绿 / repository 橙 / model 灰…），附图例；
  - 边：带箭头，hover 浮出代码说明；`route/data/impl` 用线型区分；悬空 target 虚线边框；
  - 交互：单击选中并高亮一跳邻域（其余降透明度）；双击以该节点为 root 展开；滚轮缩放、拖拽平移、小地图；
  - 工具栏：方向（上下游/仅上游/仅下游）、深度（1/2/3/全部）、图/列表切换、刷新；选中节点后方向与深度作用于该节点邻域，未选中时作用于全图。
- **列表视图**：el-table，列＝符号、代码说明、所属目录、上游数、下游数、更新时间、操作（图中定位 / 让 AI 修改）；支持按说明排序与过滤，照顾「不想看图只想查表」的场景。

### 6.4 右栏：改得动

- 完整 ID（一键复制）+ 所属目录 + 代码说明（可编辑，保存后 `origin=manual`）；
- **上游（谁调用它）/ 下游（它调用谁）**两个列表，每条带边说明，点击跳转选中；
- 主按钮 **「让 AI 修改这里」**：弹框预填结构化 prompt——

  ```
  请修改以下代码位置：
  位置：internal/logic/chat/send.go#Send
  所属目录：/Users/.../chengzi-agent-server
  代码说明：校验会话归属后写入消息并触发推理
  上游：SendHandler（解析请求并鉴权）
  下游：SaveMessage（落库）、Dispatch（分发到客户端工具循环）
  修改诉求：<用户填写>
  要求：先核对地图上下游确认影响面，改完同步更新代码地图。
  ```

  确认后跳转对话页（选 coding agent、归属当前空间/目录）并预填，用户可再编辑后发送。**不自动发送**——地图页负责把上下文备齐，发号施令权在人。
- 次按钮「复制位置」：`dir + symbolId` 纯文本，贴进任何对话都能用。

### 6.5 视觉基调

沿用控制台现有 Element Plus 主题（`element-theme.css`），浅色画布、模块色取 Element 功能色系（primary/success/warning/info），不另起设计语言。

## 7. 分期落地

| 阶段 | 范围 | 验收 |
| --- | --- | --- |
| **P1（闭环最小集）** | 表 + 迁移；dirs/search/graph/edges/batch/prune 六个 API；客户端两个内置工具 + 上下文注入；code-map 技能硬规则；控制台图页（G6 分层布局、搜索定位、详情面板、列表视图、让 AI 修改预填跳转） | 对一个真实目录冷启动建图 → 页面搜「某业务」能定位 → 让 AI 改一处 → 地图自动更新 |
| **P2** | 健康面板（stats API + 悬空/陈旧清单）、说明人工编辑、跨目录边、桌面端内嵌、git 变更联动标陈旧 | 地图失真可被发现并自愈 |
| **P3** | 静态分析校准（tree-sitter/LSP 比对）、版本快照（按 commit 存图、diff 两个版本的逻辑变化） | 地图可信度量化 |

## 8. 风险与取舍

- **地图失真**是最大风险：AI 忘记回写或说明写错。对策＝技能硬规则 + 改后自检 + 健康面板 + 自愈，P3 静态校准兜底；接受「地图是导航不是真相」，点击位置后 AI 仍会 read 实际代码。
- **粒度失控**（图太大看不懂 / 太粗没用处）：技能规定只记业务链路，UI 用深度/方向收窄视野；500 节点上限强制按模块看。
- **ID 漂移**（重命名/移动文件）：prune + 重写是 P1 方案；P2 可让 AI 在重构任务里显式做「旧前缀 → 新前缀」的批量迁移。
- **不做**：实时静态调用图、逐行注释、自动推断边（P1 全部由 AI 显式写入，保证每条边都有语义说明）。