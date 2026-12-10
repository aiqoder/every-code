# 能力拓展（Ability Store）· 功能规划 v2

> v2 变更：与服务端后台现有资源对齐。后台已具备全局智能体（`agents.user_id=0`）、全局技能库（`skill_library.user_id=0`）、智能体导出（`.agent.json`）；**没有全局 MCP 概念**（`mcp_servers` 按 `user_id + client_id` 私有）。因此「能力拓展设置」页是现有资源的**上架层**，不是新造一套资源；MCP 需要新增模板表。另修正 v1 中“技能回填全局条目 folder”的错误做法（全局条目所有用户共享，无法指向各机器本地目录）。

## 一、现状与要对齐的东西

| 东西 | 现状 | 对能力拓展的影响 |
| --- | --- | --- |
| 全局智能体 | `POST/GET/PUT /admin/agents`，`UserID=0`，只读；导出是 `.agent.json`（纯配置，工具技能只写名字） | 不能直接把 `.agent.json` 给桌面安装（桌面装的是 `.cpk` zip）。需要服务端把全局智能体**打包成 `.cpk`** 作为版本资产 |
| 全局技能 | `/admin/library/skills`，`UserID=0`，`protocol=server`，文件在服务端 `data/skills/<folder>`；有 `/admin/library/skills/:id/export` 出 zip | 可复用其 zip 作为安装资产；但用户侧没有下载全局技能的正规入口，需走 store 下载接口 |
| 全局工具库 | `tool_library` 的 `user_id=0` 条目 + 服务端预定义工具，`executor=client` 的由客户端同名工具执行；条目带 `tool_version` | 内置工具的唯一来源：不进 `.cpk`、不进智能体配置，所有智能体固定可用；客户端只负责同名同版本的实现与上报 |
| 智能体绑定 | `agent_tool_bindings` / `agent_skill_bindings`，预定义工具只建绑定 | 打包时据此决定包内技能；内置工具不进包，由全局工具库给所有智能体 |
| MCP | `mcp_servers` 按 `user_id + client_id` 私有；定义存服务端、连接在本机 | 目录侧要新增**全局 MCP 模板**；安装 = 用模板生成用户自己的 server 记录 |
| 桌面能力中心 | 智能体 / 技能库 / MCP 服务三块，已有本机包安装（`.cpk`）、技能导入、MCP 连接 | 新增「能力拓展」只做发现与安装，管理仍回原分区 |

结论：**目录只存“上架配置 + 版本资产”，资源本体仍在现有表里**。这样后台改动小，桌面安装器也能全部复用现有链路。

### 1.1 工具版本（tool version）

每个工具只有一个版本字段，不做语义比较、不做区间判断：

- 定义侧：全局工具库条目存 `tool_version`；包/用户工具的定义里写 `version`（缺省 `1.0.0`）。
- 上报侧：`client_inventory` 只上报「服务端要求客户端实现的内置工具名」（`read`/`write`/`edit`/`rm`/`grep`/`find`/`shell_exec`/`shell_session_list`/`bash_output`/`kill_shell`/`write_stdin`/`webfetch`），条目只带 `name`；包同步与对话清单里的工具定义另带 `version`。
- 调用侧：`tool_call` 帧的 metadata 带 `toolVersion`；客户端只认本机同版本的工具，对不上直接报错，不退化成旧实现。
- 升级约定：参数或语义变了就升版本；服务端先更新全局库版本，再要求客户端同步升级，错配会在第一次调用时暴露而不是静默跑错。


商店安装 = 从服务端下载一个安装包：装到本机后与本地导入的包完全等价（同样可配置、可导出、可上报到服务器），`source: store` 只作为来源标记展示，不参与功能开关。

## 二、服务端后台「能力拓展设置」页面

挂在现有 AdminLayout 下，菜单新增一项，路由 `/admin/capability-store`，页面内三个 tab：智能体 / 技能 / MCP 服务。沿用现有 Element Plus 页面风格（参照 `web/src/views/console/library/skills.vue`）。

### 2.1 通用：条目头信息

每条上架条目（不分类型）都配置：

- `slug`（上架标识，小写字母数字中划线，唯一；安装端用它做本地目录名）
- 标题、一句话简介、长描述（Markdown）、图标/封面
- 标签、排序权重、是否推荐（featured）
- 可见性：`public`（匿名可浏览）/`login`（登录可见）/`private`（仅指定用户组，v2 再开）
- 最低客户端版本 `minClientVersion`
- 状态：`draft` / `published` / `offline`

### 2.2 智能体 tab

- 来源两种：
  1. **从全局智能体上架**（主路径）：选一个 `UserID=0` 的智能体 → 点「生成安装包」。
  2. **上传 `.cpk` / `.agent` 包**：给已在本机做好的包直接分发（走同一套校验）。
- 「生成安装包」= 服务端组装 `.cpk`：
  - `prompt.md` ← 智能体 `systemPrompt`
  - `manifest.yaml` ← id=`slug`、name、description、version（智能体 `version` 或上架时手填）、author、minClientVersion
  - `manifest.skills` ← 绑定的全局技能，逐个把服务端 `data/skills/<folder>` 导出到包内 `skills/<name>/`
  - 不写内置工具：`read / shell_exec…` 由后台「全局工具库」统一提供给所有智能体，`manifest.yaml` 不再声明 `predefinedTools`（老包忽略），包也不应自带同名工具。
- **可打包性检查（必须做）**：
  - 绑定了非预定义工具（`origin=custom` 的 http/websocket 工具）→ 包里无法表达执行体，标「不可完整离线安装」。两种处理：阻止上架，或允许上架但标记 `requiresOnline`（安装后仅提示“该智能体依赖服务端工具，需联网使用”）。
  - 绑定的包私有技能（`origin=package`）→ 只能随原包走，检查时提示并剔除。
  - 技能目录缺失/为空 → 阻止保存该版本。
- 预览：生成后可在后台下载/查看包内清单（文件名、体积、文件数、sha256）。

### 2.3 技能 tab

- 来源：从全局技能库选择（主路径），或上传技能 zip。
- 上架即冻结版本：版本号默认取 `v<内容哈希前 8 位>`，允许手填可读版本（如 `1.0.0`），落 `store_item_versions`。
- 校验：必须有 `SKILL.md`、frontmatter 有 name/description；单文件 ≤2MB、总文件 ≤200、解压后 ≤32MB；含可执行脚本（`.js/.py/.sh`）时自动打「含脚本」标签。
- 技能**不要求**用户在后台填 folder；服务端只认自己 `data/skills` 里的目录，导出 zip 时用 `skills.Store.ReadAll`。

### 2.4 MCP 服务 tab（新模型）

现有 `mcp_servers` 不能当模板用，新增 `mcp_templates`：

- 名称、slug、简介、transport（stdio/http/sse）
- `command`、`args`、`url`（stdio 与 http 各自展示）
- `env_schema` / `headers_schema`：**只声明需要用户填的键**（键名、说明、是否必填、是否敏感、默认值），不存值
- 安装说明（如“需要先安装 Node 18+”“需要 GitHub Token”）、标签（需密钥 / 需本机命令 / 需联网）
- 版本：模板修订即产生新版本（字段哈希），历史版本保留供“安装指定版本”

### 2.5 发布与版本

- 「发布」动作：写 `store_items.status=published`，同时冻结当前资源快照成一个 `store_item_version` 资产（智能体=服务端现打 zip；技能=导出 zip；MCP=模板 JSON），计算 sha256、size、fileCount 落库。
- 资源后续被编辑不会自动影响已发布版本；管理员需显式「发新版本」。
- 下架：`status=offline`，已安装用户不受影响，只在新安装列表里隐藏。

### 2.6 数据模型

```text
store_items           id kind(agent|skill|mcp) slug ref_type(agent|skill|upload|mcp_template)
                      ref_id title summary description icon_url tags_json
                      visibility sort_weight featured status
                      min_client_version requires_online created_at updated_at
                      unique(kind, slug)

store_item_versions   id item_id version changelog asset_kind(zip|json) storage_key
                      checksum_sha256 size_bytes file_count manifest_json
                      created_at  unique(item_id, version)

mcp_templates         id slug name description transport command args_json url
                      env_schema_json headers_schema_json readme
                      version updated_at  unique(slug)

store_installs        id user_id client_id item_id version action(install|uninstall|error)
                      error_stage error_msg created_at     -- 统计用途，不作为真相
```

`skill_library` 增加 `origin='store'` 与 `store_item_id` 两个字段（与现有 `origin=custom|package` 并列），让“我安装的副本”在技能库里可识别，卸载时可定位。

### 2.7 后台接口

```text
GET/POST        /admin/store/items                列表 / 新建上架
GET/PUT/DELETE  /admin/store/items/:id            详情 / 编辑 / 删除
POST            /admin/store/items/:id/publish    发布并冻结版本（返回校验报告）
POST            /admin/store/items/:id/versions   手动追加版本
POST            /admin/store/items/:id/offline    下架
GET/POST/...    /admin/mcp/templates[/:id]        MCP 模板 CRUD
GET             /admin/store/items/:id/preview    包内清单预览
```

## 三、桌面端消费接口

```text
GET  /store/items?kind=&q=&tag=&status=&page=&sort=featured|latest|name
GET  /store/items/:kind/:slug
GET  /store/items/:kind/:slug/versions
GET  /store/items/:kind/:slug/versions/:version/download
     → 流式文件；响应头 X-Content-Sha256 / X-File-Name / X-File-Count
POST /store/installs                                安装回执（可选，失败不阻断）
GET  /store/config                                  目录开关、匿名浏览、缓存 TTL
```

- 下载走同源流式接口，鉴权沿用现有 `api_key` 查询参数（与 `utils/request.ts` 一致），不做外链签名 URL —— 减少跨域、防盗链和过期管理三件事。
- 下载放在**主进程**：渲染层把 `{ url, apiKey, kind, itemId, version, checksum }` 传给主进程，主进程流式落 `.stage` 并计算 sha256，避免 32MB 级文件走 IPC。
- 目录接口返回 `cacheTtl`，渲染层缓存列表与详情，离线时展示缓存（带缓存时间）。

## 四、三类能力的安装语义（修正版）

### 4.1 智能体

- 下载 `.cpk` → 复用 `installPackageFile`（内置工具名与全局工具库预定义名作为 reserved）→ 写入 `packages/<id>/<version>`。
- 装完走现有 `syncPackageAgent` 投影成**我自己的智能体副本**（`UserID=我`，可编辑可删），不引用发布者的全局智能体记录。
- 命名冲突：包 `id` 已被本机占用且来源不同 → 提示改名或覆盖；不允许静默覆盖。
- `requires_online` 的条目安装后提示“依赖服务端工具，离线不可用”。

### 4.2 技能

- 下载 zip → 解压到 `~/.everycode/capabilities/skills/<slug>/<version>/`。
- **必须新建本人 + 本客户端的技能条目**，不复用全局条目：

  ```
  POST /library/skills {
    name, description,
    protocol: 'websocket',
    folder: '<本机绝对路径>',
    content: '',
    origin: 'store',
    storeItemId: <id>
  }
  ```

  原因：全局技能是 `protocol=server`、`folder` 指向服务端 `data/skills`，共享给所有用户，不能按机器改写；而脚本要在本机执行，必须像包技能一样用 `protocol=websocket` + 本机绝对路径。这与 `package_sync.go` 里包技能的处理完全一致。
- 装完后，智能体要使用它，需要绑定这条新技能条目（能力详情里给一键“绑定到当前智能体”入口）。
- 技能库里会同时出现“全局技能（只读）”和“我安装的副本”，通过 `origin=store` 标签与分组区分，避免用户以为是重复数据。

### 4.3 MCP 服务

- 目录条目是模板；安装时用户填写 `env_schema` / `headers_schema` 里的必填项（敏感项输入框打码）。
- 提交后走现有 `POST /mcp/servers`（带 `clientId`）创建**我自己的 Server 记录**，字段由模板展开：transport / command / args / url / env / headers。
- 随即调用 `syncMcpServers` 连接并回传 `tools/list`，安装完成时就能看到工具目录；连接失败不算安装失败，标「已安装·连接失败」并给排查提示。
- 密钥处理沿用现有架构（定义在服务端、连接在本机）；把“密钥只存本机”作为后续加固项，不在本期改架构。

## 五、桌面端统一安装流水线

```
resolve → download(主进程流式+进度) → verify(sha256) → stage → commit(原子 rename)
→ register(capabilities/index.json) → activate(kind 各自) → report(可选)
```

- item 级单飞锁，重复点击合并；同版本已安装直接返回“已安装”。
- 安装结束后才写索引；任何阶段失败清理 stage，不留半装。
- 启动时清理 `capabilities/.stage-*`。
- 进度按 `installId` 推送 `capability:progress`，渲染层按 id 更新卡片，避免并发串台。
- 智能体额外阶段：安装后刷新包列表 + 投影 + 可选设为当前智能体；技能额外阶段：目录落盘后创建服务端条目并回填 `librarySkillId`；MCP 额外阶段：创建记录 + 连接 + 回传目录。

## 六、本机数据模型

新增 `src/main/loop/capability/`：

```
capability/
├── paths.ts      capabilitiesRoot()/skillsRoot()/stageRoot()
├── store.ts      index.json 原子读写
├── download.ts   主进程流式下载 + sha256
├── install.ts    流水线、队列、锁、进度事件
├── agent.ts      package/install.ts + 投影
├── skill.ts      落盘 + /library/skills 建条目 + 绑定入口
├── mcp.ts        模板展开 + /mcp/servers + 连接回传
└── index.ts      IPC 注册
```

索引（与 v1 相同，增加 `storeItemId`、`requiresOnline`）：

```json
{
  "version": 1,
  "items": [
    { "kind": "agent", "storeItemId": 1021, "slug": "code-reviewer", "version": "1.2.0",
      "status": "installed", "packageId": "code-reviewer", "contentHash": "sha256:…",
      "installedAt": "…", "pinned": false, "ignoredVersion": "" },
    { "kind": "skill", "storeItemId": 3302, "slug": "pdf-tools", "version": "0.3.0",
      "path": "capabilities/skills/pdf-tools/0.3.0", "librarySkillId": 8891,
      "contentHash": "sha256:…", "localEdited": false },
    { "kind": "mcp", "storeItemId": 4401, "slug": "filesystem", "version": "2.0.0",
      "serverId": 77, "configHash": "sha256:…" }
  ]
}
```

真相边界：智能体装没装仍以 `packages/index.json` 为准；技能实体在磁盘 + `skill_library`；MCP 实体在 `mcp_servers`。能力索引只存“目录关联 + 来源 + 校验值”。

## 七、桌面界面

侧栏新增第四个分区「能力拓展」，与现有三个分区并列。二级 tab：智能体 / 技能 / MCP 服务。

- 顶部：搜索、状态筛选（全部/未安装/已安装/可更新）、排序、刷新。
- 卡片：图标、标题、发布者（后台配置的发布者名或“官方”）、版本、体积、标签（含脚本/需密钥/需本机命令/需联网/推荐）、状态徽标。
  - 图标口径：以 `.cpk` 包内的头像为准（`manifest.yaml` 的 `avatar`，未声明退回包根 `icon.png`），服务端上传/发布时解出来存成 `GET /store/agents/:slug/icon`；客户端本机已装时直接读包内头像，保证商店卡片与能力中心是同一张图。管理端不单独配图标，编辑展示信息也不会清空它。
- 详情抽屉：简介 + Markdown 长描述、**安装前须知**（文件清单、是否执行本机命令、需填哪些配置、依赖客户端版本）、版本列表与更新说明、体积、底部操作栏（安装/更新/卸载/打开目录/绑定到当前智能体）。
- 安装进度：分步进度条 + 重试 + 失败原因（阶段化文案）。
- 已安装条目 → 「管理」跳回对应分区，不复制管理界面。
- 空态：未登录（禁用安装并导登录）、离线（缓存列表）、目录为空（提示管理员尚未发布）。

## 八、安全与校验

1. sha256 必填并强制校验；服务端发布时算好，响应头回传，主进程落盘前比对。
2. 只允许从配置的 API host 下载，禁止跨主机重定向。
3. 复用 `package/zip.ts` 上限（32MB/64MB/4000 文件）；技能包再加单文件 2MB、200 文件上限。
4. 安装阶段绝不执行包内脚本；MCP 连接只在用户确认安装后发生。
5. 安装前明示权限：含脚本、stdio 的 command/args 原样展示、需填写敏感项、联网需求。
6. `slug` 仅 `[a-z0-9._-]`，落盘路径必须在 `dataRoot()` 下，路径穿越由现有 zip 逻辑兜底。
7. 禁止降级安装；`minClientVersion` 不满足时禁用按钮并标明要求。
8. 同名技能目录冲突 → 默认拒绝，需显式确认覆盖；更新前备份到 `capabilities/.backup/`。

## 九、更新与卸载

- 目录版本 vs 本机版本 → 标「可更新」；`pinned` / `ignoredVersion` 不提示。
- 更新成功后再删旧版本；失败保留旧版本并显示“仍是旧版本”。
- 技能本地被改（`contentHash` 不一致）→ 标「本地已修改」，更新前备份并告知路径。
- 下架条目：已安装侧保留，标「已下架」，仅允许卸载。
- 卸载：智能体（清服务端投影 → 删包 → 摘索引）；技能（删本地目录 → 删本人技能条目 → 摘索引，仍被智能体绑定时二次确认）；MCP（停连接 → 删 server 记录 → 摘索引）。
- 卸载幂等，索引最后摘除，可中断重试。

## 十、分期与验收

**M1 后台设置页 + 目录接口（无安装）**
- `store_items / store_item_versions / mcp_templates` + 后台三个 tab；智能体「生成安装包 + 可打包性检查」；技能选择上架与版本冻结；MCP 模板 CRUD；发布/下架。
- 验收：后台能上架三类各一条；`/store/items` 能按 kind 拉到列表与版本；包预览清单与 sha256 正确。

**M2 桌面目录浏览 + 智能体安装**
- 能力拓展分区、三个 tab、详情抽屉、缓存；主进程下载/校验/安装/投影整条链路。
- 验收：装完智能体出现在「智能体」分区可选、可对话、可绑定技能；断网、校验失败、重复点击、装到一半退出都不留脏目录。

**M3 技能安装 + MCP 安装**
- 技能落盘、建本人条目（`origin=store`）、绑定入口、同名冲突；MCP 模板填写、建记录、连接回传。
- 验收：装完技能能被智能体调用（`metadata.folder` 是本机路径）；MCP 工具出现在「MCP 服务」并可绑定；技能库能区分全局条目与安装副本。

**M4 更新/卸载/运维**
- 更新检查、pin/忽略、下架态、备份、阶段化错误、安装回执统计；后台安装量看板（可选）。
- 验收：升版提示、失败保留旧版、本地修改后更新有备份、卸载干净且可重试。

**M5 后续**
- 用户发布到目录（复用同一套资产与校验 + 审核流）；依赖（智能体包依赖 MCP 模板时一键齐装）；本机密钥存储加固。

## 十一、改动清单

服务端（chengzi-agent-server）：

- 模型与迁移：`store_items`、`store_item_versions`、`mcp_templates`、`store_installs`；`skill_library` 加 `origin='store'`、`store_item_id`。
- logic/handler：`internal/logic/store`（上架、发布冻结、打包、可打包性检查、下载流）、`internal/logic/admin/mcp_template`。
- 打包器：从全局智能体 + 绑定技能目录 + 预定义绑定生成 `.cpk`（复用 `pkg/skills` 的 `ReadAll/ZipFiles`）。
- 接口：`/api/admin/store/*`、`/api/admin/mcp/templates`、`/api/store/*`。
- 后台前端：`web/src/views/admin/store/index.vue`（三 tab）+ 组件（智能体选择/打包预览、技能选择、MCP 模板表单）+ 路由与菜单。

桌面端（every-code）：

- `src/shared/capability.ts`：目录条目、版本、安装状态、进度事件、索引类型。
- `src/renderer/src/api/store.ts`：列表/详情/版本/下载参数/回执 + 缓存。
- `AgentsView.vue`：scope 扩为 `agents | skills | mcp | store`，侧栏加入口。
- `src/renderer/src/views/store/`：`StoreView.vue`、`StoreCard.vue`、`StoreDetailDrawer.vue`、`InstallProgress.vue`、`SkillBindDialog.vue`。
- `src/main/loop/capability/*` + `loop/index.ts`、`preload/index.ts`、`index.d.ts`。
- `inventory.ts`：技能根加受管目录，`LoopSkillSource` 加 `'store'`。

测试（沿用 `tests/*.test.mjs` node --test）：

- `store-contract.test.mjs`（目录/版本字段容错、状态计算、缓存）
- `capability-download.test.mjs`（sha256 不符、跨主机重定向拒绝、stage 清理）
- `capability-install.test.mjs`（流水线顺序、重复点击、原子 rename）
- `capability-skill.test.mjs`（落盘路径、同名冲突、本人条目参数、`metadata.folder`）
- `capability-mcp.test.mjs`（模板展开、必填校验、连接失败态）

## 十二、需要确认的四个点

1. **智能体上架来源**：确认主路径是“从全局智能体打包”，还是“管理员直接上传 `.cpk`”，或两者都要（本方案默认两者都要）。
2. **含服务端专属工具的智能体**：绑定 `custom` 工具时，是禁止上架，还是允许上架并标 `requires_online`（建议后者，避免大量可用内容上不了架）。
3. **技能安装的落点**：确认接受“全局技能 + 本机安装副本”在同一技能库并存（用 `origin=store` 区分），还是希望安装后隐藏全局原型（后者需要额外过滤逻辑）。
4. **MCP 模板的密钥**：本期沿用现有“定义存服务端”的模式，还是要求敏感值只落本机（后者需要扩展 `mcp_sync` 协议与前端配置流程）。
