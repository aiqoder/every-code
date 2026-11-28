# 能力中心改版 · 设计说明（配合原型）

原型：`docs/prototype/agent-capability-center.html`（浏览器直接打开，可点标签、勾选、导入、看保存态）

## 一、四条核心规则

1. **导入 = 复制到能力中心总目录**

   `~/.every-buddy/capabilities/{tools,skills,connectors}/` 是用户级原件库。导入工具（.js）、技能（目录或 zip）、连接器（MCP JSON）都落在这里，一次导入、所有智能体可勾选。

2. **绑定 = 从总目录复制到智能体目录**

   勾选后点「保存并复制」，把能力中心里的文件**复制**进该智能体的稳定目录：

```
agents/<agent-id>/tools/echo.js
agents/<agent-id>/skills/<name>/
agents/<agent-id>/connectors/<id>.json
```

- 取消勾选并保存 = 删除该智能体目录里的副本，能力中心原件保留。
- 从能力中心移除原件 = 之后不能再绑定到新智能体，但已复制出去的副本仍在、仍可用。
- 每个智能体是自包含的：删掉能力中心、换一台机器导入同样的能力，也不会影响已有智能体运行。

3. **智能体没有「全局」概念，全部来自商店或本机导入**

   客户端不维护任何服务端全局智能体。服务端后台只做「智能体商店」：管理员上传 `.cpk`、发布版本；客户端安装后只关心有没有新版本，更新即可。本地导入 `.cpk` 仍然保留（作者自用 / 离线分发）；导入后的包可以在卡片上「上报」到服务器（`POST /api/packages/sync`，按 packageId 幂等），把系统提示、工具、技能登记成服务端智能体，卸载时先清服务端登记再删本机文件。

4. **内置工具不在包里，也不在智能体配置里**

   `read / write / edit / grep / shell_exec…` 对应后台「全局工具库」：定义由服务端统一维护，实现随客户端发布，所有智能体默认全量可用。`.cpk` 清单不再声明内置工具（老的 `predefinedTools` 字段直接忽略），能力中心与智能体配置页只读展示，`agents/<id>/capabilities.json` 也不记录这份名单——cpk、能力中心、智能体三层都不再拥有「选择内置工具」的能力。每个工具只带一个 `version`：服务端按 name + 版本调用本机实现，版本对不上就报错。

## 二、智能体商店与服务端

**服务端后台**

- 复用 `store_items(kind=agent)` + `store_item_versions`：上传 `.cpk`，或从旧全局智能体生成安装包，填写 slug、版本、简介、标签、可见性。
- **每个版本必须写「版本更新说明」**：`store_item_versions.notes`（Markdown，限 2000 字，按 `新增 / 优化 / 修复 / 兼容` 分组更易读），发布时非空校验；首个版本允许只写「首个发布版本」。说明随版本冻结，不可事后修改（要改只能重新发版），避免已安装用户看到的说明与实际包不一致。
- 「发布」= 冻结当前包为版本资产，记录 sha256、大小、文件数；「发新版本」= 再上传一版并填这份说明；「下架」= 不再出现在更新列表，已安装用户不受影响。
- 后台列表按版本展示「版本号 / 发布时间 / 说明摘要 / 是否 yanked」，发版表单默认带上一版的说明草稿，减少重复填写。
- 现有全局智能体（`agents.user_id=0`）不再作为客户端数据源，只作为商店的上架来源；迁移期可一键把某个全局智能体打包成 `.cpk` 上架（说明由迁移脚本按原简介生成占位）。

**客户端接口**

```
GET  /store/agents?clientVersion=1.4.0        已发布智能体列表（最新版本 + notes 摘要）
GET  /store/agents/:slug                      版本列表（每版 notes、发布时间、体积、校验值）
GET  /store/agents/:slug/:version/download    下载 .cpk（流式，返回 X-Content-Sha256）
```

- 列表接口带**最新版本**的 `notes`，够卡片直接显示；点「更新说明」再按需拉该 slug 的版本列表，展示当前版本 → 最新版本这一段（跨多个版本时按版本分段列出）。
- 更新检查：启动时一次 + 顶部「检查更新」手动触发；按本机 `manifest.id` 对 slug 查最新版本，比较版本号。
- 更新是**换包**：下载 → 校验 sha256 → 解压到 `packages/<id>/<newVersion>` → 原子替换版本目录、清掉旧版本。**确认更新前先展示更新说明**，用户看完再点「更新到 vX」。回滚留到后续版本再做（当前实现不留旧版本目录）。
- `agents/<id>/` 目录不随版本变化：`capabilities.json` 在这里；用户设置的值按包 id 存在 `~/.every-buddy/env/<id>.json`。两者都与包版本无关，所以更新不会丢绑定、不会丢用户配置。
- 支持「跳过此版本」和「固定版本」，避免重要智能体被强制升级；被跳过的版本仍可在商店页手动更新。

## 三、页面结构

```
能力中心（原 AgentsView，去掉技能库 / MCP 两个全局分区）
├─ 智能体（全部是已安装的本机包）
│  ├─ 右上入口「智能体商店」
│  ├─ 卡片：名称、版本、来源（商店 / 本机导入）、能力数量、使用中；本机导入的包另标「已上报 / 未上报」并给「上报 / 重新上报」
│  ├─ 有更新：徽标「可更新 v0.4.0」+ 更新按钮
│  └─ 卡片「配置」→ 智能体配置页（新路由，不再弹窗）
├─ 智能体商店（侧栏第三项，智能体页右上「智能体商店」按钮也进这里）
│  ├─ 筛选：全部 / 可安装 / 已安装 / 可更新（徽标显示可安装数量）
│  ├─ 卡片：名称、版本、发布者、体积、发布时间、能力数量
│  └─ 动作：安装 / 更新到 vX / 已安装（只读）、刷新列表、导入 .cpk
│     （卡片不跳详情页；描述超过两行截断，悬停出 tooltip；更新说明在右侧抽屉里读）
└─ 我的能力（总目录管理）
   ├─ 导入：工具 / 技能 / 连接器
   ├─ 列表：按类型分组，显示大小、路径、被哪些智能体使用
   └─ 操作：打开位置 / 移除原件 / 搜索筛选
```

商店页是**安装与更新入口**，不是能力中心的一部分：从这里装进来的包直接落到 `packages/`，不经过 `capabilities/`；本机导入的包（前端工程师）不在商店列表里，只在自己的卡片上标「本机导入」。已安装的商店智能体也在这里出现，方便一处看全「哪些能装、哪些能升」。

智能体配置页 /agents/:id/config
├─ 用户设置        原 PackageUiDialog 的内容内嵌为页面；包内没有 ui/index.html 时显示空态
├─ 工具            内置工具（只读）/ 我的工具 / 插件工具
├─ 技能配置        我的技能 / 插件技能
└─ 连接器配置      MCP Server 级勾选 + 展开按工具勾选
```

「我的能力」只维护 `~/.every-buddy/capabilities/` 里的原件，不涉及任何智能体的绑定；每个条目的「被 N 个智能体使用」由扫描各智能体目录的 `capabilities.json` 统计得到。

顶部固定显示智能体的**稳定目录** `~/.every-buddy/agents/<id>` 和当前包版本；底部固定保存条（未保存数、放弃、保存并复制）。左侧可查看「磁盘结构」。

### 交互要点

1. **勾选只是意图**，保存时才发生复制；保存条会说明复制目标。
2. **内置工具始终启用**：`read / write / edit / shell_exec…` 由后台全局工具库统一提供，所有智能体固定全量可用，配置页只读，不可取消，不参与复制。
3. **插件自带能力只读**：已在包内，不复制，按 `pkg:` 名字直接引用。
4. **连接器二级勾选**：勾 Server = 全选工具；只勾部分 → Server 半选；未连接的 Server 可先保存定义，工具暂不可勾选。副本里的连接定义带勾选的工具白名单。
5. **导入抽屉**：读取文件 → 校验（工具 .js 格式、技能必须有 SKILL.md、连接器 JSON schema）→ 复制进能力中心 → 列表立刻出现、可勾选。
6. **我的能力页**：只维护总目录原件。导入、移除、打开位置都在这里；列表按工具 / 技能 / 连接器分组，标「未使用 / 已连接 / 含密钥」，并显示被哪些智能体复制使用。移除原件前提示：已复制的副本不受影响，但不能用于新绑定。
7. **更新**：卡片直接更新，或顶部「检查更新」批量；更新只换 `packages` 里的版本，不动 `agents/<id>/`。

8. **商店入口**：智能体页右上「智能体商店」按钮 → 侧栏第三项商店页；商店页按「可安装 / 已安装 / 可更新」筛选，安装后立刻出现在智能体列表，更新完成同步回到智能体卡片。
9. **更新说明**：卡片上的「更新说明」链接、以及点「更新」时，都先打开右侧说明抽屉——顶部 `v0.3.4 → v0.4.0`，再列发布者 / 发布时间 / 包大小，正文按「新增 / 优化 / 修复 / 兼容」分段；从「更新」进来时底部是「取消 / 更新到 v0.4.0」，只查看时是「关闭」。说明内容来自服务端 `store_item_versions.notes`，客户端只读，不提供详情页。

## 四、磁盘模型

```
~/.every-buddy/
├─ capabilities/                 # 能力中心总目录（原件，导入落这里）
│  ├─ tools/echo.js
│  ├─ skills/code-review-checklist/SKILL.md
│  └─ connectors/github.json
├─ agents/<agent-id>/            # 每个智能体的稳定目录（不随版本变）
│  ├─ capabilities.json          # 绑定清单：复制了什么、来源哈希
│  ├─ tools/echo.js              # 副本
│  ├─ skills/code-review-checklist/   # 副本（整目录）
│  ├─ connectors/github.json     # 副本
│  └─ .backup/                   # 覆盖前备份的旧副本
├─ packages/<id>/<version>/      # 商店下载或本机导入的包（只读，升级即替换）
└─ env/<id>.json                 # 用户设置保存的值（原「配置弹窗」）
```

`capabilities.json`（`agents/<id>/` 下，记录复制自哪份原件）：

```
{
  "version": 1,
  "agent": { "id": "code-reviewer", "version": "1.2.0" },
  "bound": {
    "tools": [
      { "id": "echo", "name": "echo", "description": "回显文本",
        "sourceHash": "sha256:1a2b…", "copiedAt": "2026-11-25T10:20:00+08:00" }
    ],
    "skills": [
      { "id": "code-review-checklist", "name": "代码审查清单",
        "description": "按严重度分级列出必查项",
        "sourceHash": "sha256:9f8e…", "copiedAt": "2026-11-25T10:20:00+08:00" }
    ],
    "connectors": [
      { "id": "github", "name": "github", "description": "",
        "sourceHash": "sha256:5c7d…", "copiedAt": "…",
        "tools": ["list_prs", "get_diff"] }
    ]
  },
  "updatedAt": "2026-11-25T10:20:00+08:00"
}
```

- `sourceHash` 用于发现「能力中心原件更新了」和「智能体里的副本被本地改过」。
- 保存是增量复制：新增的复制、取消的删副本、内容变化的覆盖（覆盖前把旧副本放入 `agents/<id>/.backup/<timestamp>/`）。
- 写盘顺序：先复制到临时目录 → 校验 → 原子 rename → 最后写 capabilities.json；中途失败不留半套。

## 五、副本的更新与冲突

| 情况 | 行为 |
| --- | --- |
| 能力中心原件更新（hash 变） | 列表标「可更新」，保存时覆盖副本；不自动同步，避免改到一半被替换 |
| 智能体里副本被本地修改 | 标「本地已修改」，覆盖前备份并提示路径 |
| 能力中心原件被移除 | 已复制的智能体不受影响；列表里该行变灰并标「来源已移除」，只允许取消勾选 |
| 两个智能体共用同一技能 | 各自一份副本，互不影响（代价是占磁盘） |

## 六、代码落点

| 模块 | 改动 |
| --- | --- |
| `views/agents/CapabilityLayout.vue`（新） | 能力中心外壳：侧栏三项「智能体 / 智能体商店 / 我的能力」（不显示数量），替代原 `AgentsView.vue` 的分区 |
| `views/agents/AgentListView.vue`（新） | 智能体列表：卡片只来自本机包，标「商店 / 本机导入」、可更新徽标、检查更新、导入 .cpk、打包、卸载 |
| `views/agents/StoreView.vue`（新） | 智能体商店：可安装 / 已安装 / 可更新筛选，安装、更新、刷新、导入 .cpk |
| `views/agents/LibraryView.vue`（新） | 我的能力：分组列表、筛选、导入、移除、打开位置、使用情况 |
| `views/agents/AgentConfigView.vue`（新） | 配置页 `/agents/:id/config`：用户设置 / 工具 / 技能 / 连接器四项 + 保存并复制 + 磁盘结构 |
| `views/agents/components/capability/VersionNotesDialog.vue`（新） | 版本更新说明弹窗，商店与列表共用；更新前确认也走这里 |
| `views/agents/capabilityUi.ts` / `storeInstall.ts`（新） | 体积/日期/版本比较、更新说明解析；商店版本下载 + sha256 交给主进程安装 |
| `api/catalog.ts` | `listAgents()` 改为读本机包；服务端智能体只留给定时任务的 `listServerAgents()` |
| `router` | `/agents`、`/agents/store`、`/agents/library`、`/agents/:id/config` |
| `main/loop/capability/*`（新） | 总目录索引与导入校验、绑定复制/删除与备份、`capabilities.json`、使用统计、运行时解析、IPC |
| 商店安装 | 复用 `main/loop/package/install.ts` 的 `installStorePackage`（sha256 校验 → 解压 → 替换版本目录），渲染层下载 |
| `preload` + `index.d.ts` | 顶层 `api.capability.*`（library / state / save / resolve / import* / remove / open*Dir / installStore） |
| 服务端 | `store_items / store_item_versions` 上架与发布（`notes` 非首版必填、发布后冻结）；`/store/agents*` 接口；管理端 `web/src/views/admin/store/` |

运行时解析顺序（每个智能体独立）：内置工具（全局工具库，固定全量）→ 插件包工具 → 该智能体目录 `tools/`；技能同理。

**去掉的东西**：客户端 `/agents` 全局列表、`syncPackageAgent` 的服务端投影、`agents.user_id=0` 的读取逻辑、`agent_tool_bindings / agent_skill_bindings` 作为桌面真相。

## 七、与现状的迁移

1. 服务端把现有全局智能体打包上架为商店条目（管理员逐个确认，不自动发布）。
2. 客户端升级后：已安装本机包继续可用；绑定与用户配置从旧 `packages/<id>/<version>/` 一次性迁到 `agents/<id>/`，旧目录读出来写过去。
3. 服务端旧绑定（`agent_*_bindings`）在首次打开配置页时拉取作为默认勾选，保存后写本机；之后只读本机。
4. `PackageUiDialog` 的 iframe / `ecpkg` 协议保留，宿主从弹窗换成页面内的面板。
5. 包内 `manifest.skills` 继续作为包默认技能，展示为「插件技能（只读）」；`manifest.predefinedTools` 不再支持，老包里的字段忽略。
6. 旧全局技能库、MCP 页面下线；MCP Server 定义迁到 `capabilities/connectors/`，绑定即复制 JSON。
7. 首次升级时，把旧 `~/.every-buddy/tools/*.js` 与已安装技能视为能力中心原件（不在原地删），由用户在各智能体里重新勾选。

## 八、待确认

1. 智能体目录名用 `manifest.id`（包作者定的）还是商店 slug？两者不一致时以哪个为准？
2. 更新是默认自动下载、下次启动生效，还是必须用户点「更新」？原型按手动点。
3. 连接器副本里的敏感值（Token、连接串）跟着复制，还是副本只存引用、密钥留在能力中心一处？
4. 技能副本较大时是否接受重复占用磁盘（比如 32MB × N 个智能体）；不接受的话需要改成硬链接，但硬链接在跨盘 / Windows 上有约束。
5. ~~内置工具是否允许按智能体关闭（如某智能体禁用 `shell_exec`）？~~ 已定：不允许。内置工具对应后台全局工具库，所有智能体固定全量可用，cpk 与配置页都不再提供开关。
