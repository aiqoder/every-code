# cpk 包机制回忆与迁移说明

用途：把已经删掉的 `.cpk` 插件包体系完整回忆一遍，并给出「旧机制 → 现在这套本地工具/技能/连接器」的迁移方案，包括你记得的「安装后把包内 skill/tool 重命名为 `agent名_skill名` / `agent名_tool名`、自动注册进用户 skills 和 tools 目录」该怎么落。

结论先行：

1. 旧机制的本体是 **zip + manifest → 解压到 `packages/<id>/<version>/` → 登记 `index.json` → 投影成服务端私有智能体**。包里的 skills/tools 一直留在包目录里，运行时按目录归属扫描。
2. 「重命名成 `agent_skill`」这一层，仓库历史里**没有实现**（历史用的是 `pkg:<包id>:<技能名>` 命名空间 + `websocket` + 绝对 `folder`）。本文把它当成待确认规格重新定义，并给出可落地的别名方案。
3. 现在这套已经没有「包」了：`~/.every-buddy/{tools,skills,mcp}` 三个本地目录是唯一真相，服务端只按 `(user, clientId, name)` 存条目和绑定。迁移要做的是把「包的整体」拆成「一个个可独立绑定的能力条目」。
4. **已定：不做物理改名**。工具改为「注册名 + 本机绝对路径」双标识——`tool_library.folder` 存路径，`tool_call` 帧下发，客户端按路径加载。技能本来就是路径寻址（`folder`），无需改动。详见 4.8。

---

## 一、旧机制逐层拆解（代码依据：`5f7e2ce^`）

### 1.1 包格式

```
<id>-<version>.cpk (zip)
├── manifest.yaml        # id / name / description / version / author / minClientVersion / avatar / skills[]
├── prompt.md            # 系统提示词，文件名固定，不在 manifest 里声明
├── icon.png             # 头像，客户端直接读包根，≤512KB
├── skills/<名>/SKILL.md # frontmatter 必须有 name + description
├── tools/<名>.js        # 一个文件一个工具，CommonJS，导出 { name, description, parameters, run }
└── ui/index.html        # 可选配置界面，ecpkg:// 沙箱 iframe
```

清单里被刻意去掉的字段（老包写了也不报错，直接忽略）：`systemPrompt`（改读 `prompt.md`）、`predefinedTools`（内置工具由服务端全局工具库统一提供）、`maxSteps`、`env`（配置项交给包内 `ui/index.html`）。

### 1.2 安装（`src/main/loop/package/install.ts`）

1. 只收 `.cpk` / `.agent`（zip）；zip ≤32MB、解压 ≤64MB、文件 ≤4000；剔 `__MACOSX`、`.DS_Store`、单层根目录包裹。
2. 解析校验 manifest、`minClientVersion`、`prompt.md`、`icon.png`、每个 `skills/<name>/SKILL.md`、`ui/index.html`。
3. 拒绝降级（已装版本更高时不许回退）。
4. 解压到临时目录 → 逐个 `require` 校验 `tools/*.js`（保留名、包内重名）→ `rename` 到 `packages/<id>/<version>/` → 删同 id 的其他版本目录。
5. 写 `packages/index.json`：`{ id, version, remoteId, source: store|local, installedAt, updatedAt }`。

卸载：`removeRecord` + 删 `packages/<id>/`，能力中心阶段还会一起删 `agents/<id>/` 和 `env/<id>.json`。

### 1.3 三种「注册」方式（历史上真实存在的）

| 代际 | 技能怎么进系统 | 工具怎么进系统 | 唯一性靠什么 |
| --- | --- | --- | --- |
| 早期 Go 桌面 | 技能 id 为 `pkg:<包id>:<技能目录名>`，随 catalog 上报 | 包内 `.js` 注册为客户端工具 | 命名空间前缀 |
| every-code 1.1~1.3 | `protocol: websocket` + 本机绝对 `folder` | `protocol: websocket`，名字即包内名字 | `folder` 里含 `/packages/<id>/` |
| 能力中心阶段 | 导入复制到 `capabilities/skills/<名>/`，绑定再复制到 `agents/<id>/skills/<名>/` | 同上，`capabilities/tools/<名>.js` → `agents/<id>/tools/<名>.js` | `capabilities.json` 里的 `id` + `sourceHash` |

运行时扫描顺序（同名后者覆盖前者）：内置工具 → `~/.every-buddy/tools/*.js` → 每个已安装包的 `<pkg>/tools/*.js`。

服务端投影（`views/chat/syncPackage.ts` → `POST /api/packages/sync`）：按 `packageId` 幂等 upsert 智能体 + `origin=package` 的工具/技能条目 + 绑定，返回 `agentDbId` 写回 `index.json` 的 `remoteId`。卸载先 `DELETE /api/packages/:packageId`。

### 1.4 你记忆中的方案（规格化重写，待确认）

> 包里有多个自定义 skill 和 tool；用户安装后，把每个 skill / tool 重命名为 `<agent名称>_<skill名称>` / `<agent名称>_<tool名称>`，自动注册到用户的 skills 和 tools 目录。

拆成可实现的规则：

- **注册目标**：`<数据根>/skills/<agentSlug>_<skillDir>/`、`<数据根>/tools/<agentSlug>_<toolName>.js`，与用户自己的技能/工具同池。
- **agentSlug 来源**：`manifest.id`（与包 id 一致），`^[a-z0-9][a-z0-9._-]{0,63}$`。
- **名字清洗**：工具名有硬字符集 `^[a-z][a-z0-9_]{0,63}$`，所以 `.`、`-` 一律折成 `_`；agentSlug 以数字开头时补一个字母前缀；总长 ≤64，超长先截 tool/skill 名再截 agentSlug。
- **自动注册**：安装完成即落盘，不进 `capabilities/`，也不复制第二份。
- **生效前提**：落盘后仍需按 `clientId` 同步到服务端库，并在智能体上绑定，否则模型看不到（本地目录只是实现池，不是授权）。
- **卸载**：按前缀反查删掉自己的条目，不碰用户的同名资产。

我建议不要照字面做「物理改名」，理由在第五节。

---

## 二、现状（HEAD = `5f7e2ce`）

```
~/.every-buddy/            # 或 ~/.every-buddy-dev（开发版，localDataDirName 区分）
├── tools/<name>.js        # 用户工具，一个文件一个工具
├── skills/<name>/SKILL.md # 用户技能，一个目录一个技能
├── mcp/<slug>.json        # MCP Server 配置
├── capabilities/          # 旧能力中心原件，只用于一次性复制迁移
├── agents/<id>/           # 历史副本目录，HEAD 已不再写入
└── session.json / client-id
```

- 扫描：`src/main/loop/local/{tools,skills}.ts` 只扫上述一级文件/目录。
- 同步：`src/shared/sync.ts` 的 `toolSyncInput` / `skillSyncInput`，带 `clientId`、`protocol: 'websocket'`、技能 `folder` 为绝对路径。
- 服务端唯一性：`(user_id, client_id, name)`。
- 已不存在：`packages/`、`index.json`、`manifest.yaml`、`prompt.md`、`ui/index.html`、整包安装与卸载、`/api/packages/sync`、能力中心的「导入/绑定」两层复制。

关键语义变化：**旧版一个包 = 一个智能体 = 一套能力，整体装整体卸；现在能力条目独立存在，一个智能体由多个条目绑定而成。**

---

## 三、差异对照

| 维度 | 旧 cpk | 现在 |
| --- | --- | --- |
| 安装单位 | 整包 | 单个工具文件 / 技能目录 / MCP 配置 |
| 技能存放 | `packages/<id>/<version>/skills/<名>/` | `skills/<名>/` |
| 工具存放 | `packages/<id>/<version>/tools/<名>.js` | `tools/<名>.js` |
| 智能体定义 | 包里 `prompt.md` + 头像 + 版本 | 服务端 `agents` 记录（按 clientId） |
| 配置值 | `env/<包id>.json`，包内工具用 `ctx.env` 取 | 需重新定落点（见 4.6） |
| 归属判定 | 包 id + 目录 | 需要新引入注册表（见 4.3） |
| 唯一性 | 包内自洽 | `(user, client, name)`，跨包会撞 |
| 内置工具 | 包里可自带同名覆盖 | 由 `resources/builtin-tools` 提供，自定义同名可覆盖 |
| 更新 | 换一个版本目录 | 逐条目覆盖，需处理「被本地改过」 |

---

## 四、迁移方案

分四段，每段可独立验收。

### P0 冻结与盘点

- 把本机 `~/.every-buddy/packages/`、`capabilities/`、`agents/` 打一份快照（只读，不删）。
- 用 `packages/index.json` 生成清单：包 id、版本、技能目录名列表、工具文件名列表、`remoteId`、是否有 `ui/index.html`、是否配置过（`env/<id>.json` 存在）。
- 对照服务端确认每个 `remoteId` 对应的智能体是否还在，避免迁移完出现「本地有、服务端无」的孤儿。

### P1 命名与落点（核心）

**数据根**：沿用 `dataRoot()`（`src/main/loop/paths.ts`），不新建目录层级。

**目标布局**：

```
<数据根>/skills/<agentSlug>_<skillDir>/{SKILL.md, ...}
<数据根>/tools/<agentSlug>_<toolName>.js
<数据根>/agent-assets.json        # 新增：注册表，唯一真相
```

**名字生成（纯函数，放 `src/shared/`，单独跑回归）**：

```
agentSlug = sanitizeAgent(manifest.id)        // 小写；非 [a-z0-9] → '_'；首字符非字母则前置 'a'；截 16
toolName  = sanitizeTool(tool.name)           // ^[a-z][a-z0-9_]*$，非法字符 → '_'，首字符补 'a'，截 40
skillDir  = sanitizeSkill(skillDirName)       // 禁止 / \ . 开头，非法 → '_'，截 40
final     = `${agentSlug}_${toolName}`        // 总长 >64 时先缩 toolName，再缩 agentSlug
```

- `SKILL.md` 里的 `name` 字段**不改**，展示名仍用原文；目录名才是唯一键。
- 工具文件如果自带 `module.exports.name`，与文件名不一致时以**文件名**为准，并在安装日志里提示；执行期 `jsTool` 只按导出名注册，所以要同步改写导出名，或干脆要求包作者遵守同名约定（推荐后者）。

**注册表 `agent-assets.json`**：

```json
{
  "version": 1,
  "agents": {
    "coding-helper": {
      "packageId": "coding-helper",
      "packageVersion": "1.2.0",
      "installedAt": "2026-12-03T10:00:00+08:00",
      "source": "store",
      "serverAgentId": 20,
      "skills": [{ "dir": "coding-helper_code-review", "origin": "code-review", "hash": "sha256:…" }],
      "tools":  [{ "file": "coding-helper_echo.js",     "origin": "echo",      "hash": "sha256:…" }]
    }
  }
}
```

- **前缀只负责可读性，归属以注册表为准**。这样 `foo_bar` 这种天然重名的资产不会被误判成别人的。
- 写盘顺序：落条目 → 校验（重新 `require` 工具、读技能 frontmatter）→ 写注册表 → 再同步服务端。

**冲突策略**：

| 情况 | 处理 |
| --- | --- |
| 目标名已被注册表里的**同一个** agent + 同一个 origin 占用 | 覆盖（视为更新） |
| 目标名被注册表里的**别的** agent 占用 | 拒绝安装并报占用方 |
| 目标名存在但不在注册表里（用户自建） | 拒绝，提示「先改名或删除 `coding-helper_echo`」 |
| 两个包声明同一 origin 名 | 各自带前缀，不会撞；但如果 agentSlug 撞了，按「包 id 重复」拒绝 |

### P2 智能体侧迁移

旧包里除了能力，还有三样东西要落到新模型：

| 旧 | 新落点 |
| --- | --- |
| `prompt.md` | 服务端智能体 `systemPrompt`；首次迁移时写入，之后只读展示，允许用户改 |
| `icon.png` | 智能体 `avatar`（base64 或上传后的 URL） |
| `manifest.name` / `description` / `version` | 智能体 `name` / `description` / `version` |
| `manifest.skills` 列表 | 迁移成绑定：把每个 `<agentSlug>_<skillDir>` 同步后绑定到该智能体 |
| 包内工具 | 同上，按工具名绑定 |
| 内置工具 | 不再按包配置，所有智能体固定全量可用 |

迁移顺序：**工具/技能先同步出条目 id → 再写智能体 → 最后建绑定**（绑定会校验条目存在）。

旧 `remoteId` 能命中服务端智能体时优先「认领」而不是新建，保留会话与定时任务里引用的主键。

### P3 卸载与更新

- 卸载：读注册表 → 删本 agent 名下的 skills/tools → 解绑 + 删服务端条目（`usedBy <= 1` 时删，否则只解绑）→ 删注册表记录 → 删除配置值文件。
- 更新：按 `hash` 判断条目是否被本地改过；被改过先备份到 `<数据根>/.backup/<时间>/<agentSlug>/`，再覆盖；条目集合变了的，多出来的删掉。
- 幂等：任何一步失败，重跑收敛；注册表最后写，中断不会留下「注册表说有、磁盘没有」。

### 4.6 配置值的落点（必须定）

旧机制是 `env/<包id>.json` + 工具里 `ctx.env`。新机制没有包，建议：

```
<数据根>/agent-config/<agentSlug>.json     # 权限 0600
```

- 工具通过 `ctx.agentId` → 查注册表 → 找到 `packageId` → 读该文件，只注入**本 agent** 的键。
- 继续沿用旧规则：键名 `^[A-Za-z_][A-Za-z0-9_]{0,63}$`，最多 64 项，单值 ≤16KB，总量 ≤128KB；回上游前统一脱敏。

### 4.7 同步到服务端

- 名字即注册名：`name` 用前缀名（保证 `(user, client, name)` 唯一），`description` 用 `SKILL.md` / 工具导出里的原文。
- 技能 `folder` 用新目录的绝对路径；工具 `protocol: 'websocket'`。
- 同步失败的条目要单独重试，不要因为一个条目失败把整个 agent 的绑定清空。

### 4.8 工具按 folder 定位（已实现）

**为什么不是只靠名字**：本地工具池是按 `module.exports.name` 建的一张全局表，同名先到先得。两个包都带 `echo` 时第二个会被静默忽略；即使服务端允许同名条目，`tool_call` 回到本机也无法判断该跑哪一份。所以「注册名唯一」解决模型指代，「路径」解决执行定位，两者都要。

**链路**：

```
本机文件 <数据根>/tools/echo.js
  → sync.toolSyncInput()  带 folder = 绝对路径
  → POST /api/library/tools  body.folder
  → tool_library.folder（仅 protocol=websocket 写入，http/local 一律清空）
  → 组装 bundle 时传到 AgentTool.Folder（内存字段，不落 agent_tools 表）
  → tool_call 帧 metadata.folder
  → runTool(name, args, { folder }) → loadJsToolAt(folder)
```

**各层落点**：

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 服务端模型 | `internal/model/agent.go` | `ToolLibrary.Folder`（varchar 1024，默认空串）；`AgentTool.Folder` 为 `gorm:"-"` 内存字段 |
| 服务端入参/视图 | `internal/logic/agent/library_logic.go` | `LibraryToolReq.Folder`、`LibraryToolView.Folder`；非 websocket 强制清空，超 1024 字符报错 |
| 服务端仓储 | `internal/repository/library.go`、`agent.go` | 创建/更新写 `folder`；组装 bundle 时透传 |
| 服务端下发 | `internal/logic/conversation/defined_tools.go` | `toolMeta` 把 `tool.Folder` 写进 `CallMetadata.Folder` |
| 客户端上报 | `src/shared/sync.ts` | `ToolSyncInput.folder = item.path` |
| 客户端执行 | `src/main/loop/tool/jsTool.ts` | `toolFilePath()` + `loadJsToolAt()` |
| 客户端分发 | `src/main/loop/agent/dispatch.ts`、`tool/index.ts` | 帧带 `folder` 就按路径加载，并校验注册名一致 |

**客户端的三条防线**（`toolFilePath`）：

1. 必须是 `.js`、必须存在、必须是普通文件；
2. 先 `realpath` 再比前缀——工具目录里放一条指向外部的软链也会被拦；
3. 必须落在 `<数据根>/tools` 内；Windows 按大小写不敏感比较。

注册名与文件里的 `name` 不一致时直接报错（`工具文件 X 注册的是 A，与调用的 B 不一致`），不静默执行另一份实现。

**回退**：`folder` 为空串时（历史条目、控制台手建条目）仍按 `name` 在本地工具池查找，行为与改造前一致。

**已知取舍**：

- 路径允许 `<数据根>/tools` 与 `<数据根>/packages` 两处：包内工具按包目录里的真实文件执行，不再复制到 `tools/`。
- 工具改名会留下「旧名 + 旧路径」的服务端条目。**不做同步期清理**，改为在卸载智能体时一并回收：`agentRepository.Delete` 删掉该智能体独占的工具条目（同用户、同 client、`origin=custom`、非只读、且没有别的绑定引用），参数与 HTTP 配置一起级联删除；共享条目（`client_id=''`）、预定义条目和仍被其它智能体绑定的条目一律保留。
- `chengzi-agent-sdk` 的 `LibraryToolInput.folder` / `LibraryToolView.folder` 已加到 0.1.9。every-code 的 `package.json` 仍写 `^0.1.7`（范围包含 0.1.9），发布后跑一次 `npm install chengzi-agent-sdk@0.1.9` 刷新锁文件即可。

### 4.9 安装入口（已实现）

**入口**：智能体列表页 → 「安装包」。选 `.cpk` / `.agent` / `.zip`，不回到整包运行时。

**流程**（`src/main/loop/local/agentPackage.ts`）：

1. 读 zip（`local/zip.ts`，只支持 store/deflate、不加密、单包 ≤32MB、解压 ≤64MB、≤4000 个文件）；
2. 找 `manifest.yaml`，允许包根或单层目录包裹；校验 `id`（`^[a-z0-9][a-z0-9._-]{0,63}$`）、名称、版本；
3. 整包原样写进 `<数据根>/packages/.staging-<pid>-<ts>/`（去掉外层目录，其余文件一个不裁）；
4. 工具先在暂存区 `require` 一次校验导出，并检查导出名没被别的包或本机工具占用，失败当场拒绝；
5. `rename` 成 `<数据根>/packages/<id>/<版本>/`；同版本已存在时先挪到 `.bak-<时间>`，失败按备份回滚；
6. 成功后删掉同 id 的其他版本目录与 `.bak`。

**落盘结构**（包目录是唯一事实来源，没有注册表文件）：

```
<数据根>/packages/<id>/<版本>/
├─ manifest.yaml
├─ prompt.md
├─ icon.png
├─ skills/<目录>/SKILL.md
├─ tools/<文件>.js
└─ ui/index.html
```

| 文件 | 用途 |
| --- | --- |
| `prompt.md` | 建智能体时写进 `systemPrompt` |
| `icon.png` | 上传成服务端头像；`manifest.avatar` 只接受 ≤4 字符的短表情 |
| `ui/index.html` | 包自带配置界面；没有这个文件时 `hasUi=false`，设置弹窗的「用户设置」置灰 |

**读取**（`local/packagePaths.ts`）：`packageVersions(id)` 扫 `<id>/` 下带 `manifest.yaml` 的目录并按版本号排序，`packageDir(id)` 取最高版本；`getAgentPackage` / `listAgentPackages` 每次都从目录读 manifest、技能、工具、`ui/index.html` 是否存在。旧版本装的包、手工拷进来的包都能直接识别。

**注册**（`src/renderer/src/api/packages.ts`）：落盘后依次 `syncTools()` / `syncSkills()`（能力中心会扫包内 `skills/`、`tools/`），按 `(name, clientId)` 取回条目 id，再 `agents.create`（已存在同 id 的智能体则 `agents.update`）并带上 `toolIds` / `skillIds`。任一步失败会把刚落盘的包目录撤掉，不留半套。

**冲突**：

- 别的包导出同名工具 → 拒绝，报占用方；
- 与本机 `<数据根>/tools` 里的用户工具重名 → 拒绝；
- 同一个包重复安装 → 覆盖同版本目录、清掉其他版本。

**卸载**：删智能体时，如果 `agentId` 对应到包目录，整目录删掉，同时删 `agent-config/<id>.json`（配置里有用户填的密钥，不清空而是整份删除）；服务端独占工具由 `agentRepository.Delete` 回收。列表页与配置页的删除都走 `removeAgentAndPackage`，两边行为一致。技能的服务端条目目前不自动删，未绑定的会留在技能库。

**不支持的包内内容**：`predefinedTools`（内置工具统一提供）。包级 `env` 不再由宿主提供表单，改为包自己的 `ui/index.html` 写入 `agent-config/<id>.json`。

### 4.10 包自带配置界面（已实现）

旧包的 `ui/index.html` 原样可用：协议没变，落点也回到了包目录里。

**加载通道**：`ecpkg://ui/<包id>/...` → `<数据根>/packages/<包id>/<版本>/ui/...`（多版本时取最高版本）
- scheme 在 app ready 前注册（`registerPackageUiScheme`），ready 后 `protocol.handle`；
- 只允许读该包自己的 ui 目录，`..`、空字节、跨包路径一律 404，单文件 ≤4MB；
- HTML 响应会把桥接脚本注入到 `<head>` 最前面，包自己的脚本执行时 `window.ecpkg` 已就绪；
- 渲染层 CSP 增加 `frame-src ecpkg:`。

**桥接**（`local/uiSdk.ts`，与旧版逐字一致）：`info / getEnv / setEnv / clearEnv / notify / close / theme / onTheme / onSave`，全部走 `postMessage`，iframe 里没有 Node、没有 preload。

**宿主**：列表页点「配置」直接开 `AgentSettingsDialog.vue`（980px，68vh），两页：
- 「用户设置」= `PackageConfigPanel.vue`（沙箱 iframe + 主题同步 + 「保存 / 清空本机配置」）；智能体不是安装包来的、或包没带 `ui/index.html` 时，这个页签置灰并提示原因；
- 「智能体配置」= `AgentConfigView.vue` 的嵌入模式（`embedded`），名称/头像/提示词/工具/连接器/技能绑定全都在，顶部只保留「保存」。

两页都保持挂载，来回切换不会丢填了一半的内容。单独的配置页 `/agents/:id/config` 仍在（直接输 URL 可用），页头保留「包配置」按钮与删除。包内 `ecpkg.close()` 或弹窗关闭按钮都会收起弹窗。

**配置存储**：`<数据根>/agent-config/<包id>.json`
- 键名 `^[A-Za-z_][A-Za-z0-9_]{0,63}$`，最多 64 项，单值 ≤16KB，总量 ≤128KB；
- 权限 600，先写临时文件再改名；
- 首次读取时自动迁移旧的 `<数据根>/env/<id>.json`。

**工具怎么拿到配置**：`runTool` 按脚本路径反查所属安装包（`agentPackageOfTool`），把该包的配置合并进 `ctx.env`，同时 `ctx.packageDir` 指向包目录 `<数据根>/packages/<id>/<版本>`。用户自建工具拿不到任何包配置。执行通道的 `resolveToolForFrame` 也走同一套逻辑，不另写一份。

**执行链路的两个坑（已修）**：
- 帧上带 `folder` 时必须按路径加载，且 `ctx.packageDir` 要真的透传（此前 `callJsTool` 写死空串）；
- 服务端 `HasTool` 只应校验**内置客户端工具**：客户端 inventory 只上报 read/write/... 这批名字，包内工具不在清单里，曾经因此永远挂不到模型上。

**差异提醒**：旧版有弹窗（`PackageUiDialog`）和内嵌面板两种形态；现在只保留弹窗，行为与旧版一致——点「保存」由包自己收集字段并 `setEnv`，`ecpkg.close()` 收起弹窗。

### 4.11 包图标存到服务端（已实现）

装包后本机只有包目录里的 `icon.png`，换台电脑就看不到这张图。现在安装时会把图标上传，成为智能体在服务端的头像。

**服务端**
- `POST /api/agents/:id/avatar`：multipart 的 `file`，PNG/JPEG/WebP/GIF，≤512KB（内容嗅探，不看扩展名）；落盘 `data/avatars/agent-<id>.<ext>`，同时把 `agents.avatar` 改成 `/api/agents/<id>/avatar?v=<时间戳>`，换图能立刻刷掉缓存。
- `GET /api/agents/:id/avatar`：`http.ServeFile`，鉴权接受 `api_key` 查询参数，可直接当 `<img src>`。
- 头像换回 emoji 时删除旧文件；智能体被删时连带删除。
- 一个智能体只保留一张图，换格式会清掉旧扩展名。

**客户端**
- 安装/升级包成功后读 `icon.png`（IPC `local:package-icon`，返回 data URL），转 Blob 上传；失败只记一条警告，不阻断安装。
- 配置页头像区：没上传过时显示 emoji 输入框 +「上传图片」；已经是图片时显示「已使用上传的图片」+「更换图片」/「改用表情」。
- 显示走 `resolveAvatarUrl()`：`avatar` 可能是 emoji，也可能是 `/api/agents/...`；后者补接口前缀与 `api_key`（前缀自带 `/api`，拼接时去重一次）。
- 渲染层 CSP 的 `img-src` 放开 `http: https: blob:`，否则服务端图片会被拦掉。

### 4.12 取消注册表：包目录即事实来源（已实现，取代 P1 的注册表方案）

P1 当初引入 `agent-assets.json` + 前缀改名 + 摊平复制，目的是解决「归属」和「重名」。实际跑下来代价是：

- 旧包（`packages/<id>/<版本>/`）全部识别不到，设置弹窗的「用户设置」永远置灰；
- 同一个包的内容存在两处，升级/卸载要维护两份状态；
- 注册表损坏或被手工改动后，磁盘上有文件也查不到。

现在的规则：

| 事项 | 规则 |
| --- | --- |
| 落点 | `<数据根>/packages/<id>/<版本>/`，整包原样，不摊平、不改名 |
| 归属 | 路径在 `packages/<id>/` 下就属于这个包，反查用 `packageIdOfPath` |
| 生效版本 | 同 id 下版本号最高的目录；安装成功后只保留这一个 |
| 列出技能/工具 | 直接扫包内 `skills/*/SKILL.md`、`tools/*.js`；与用户目录同名时用户目录优先 |
| 删除单条 | 包内条目 `readonly=true`，能力中心隐藏删除按钮；单独调用会报「请卸载或升级该安装包」 |
| 卸载 | 删 `packages/<id>/` 整目录 + `agent-config/<id>.json`，没有其它簿记 |
| 配置 | 仍是 `agent-config/<id>.json`，按包 id 存；工具执行时按 `folder` 反查包目录注入 |
| 工具执行 | 允许根从 `<数据根>/tools` 扩到 `<数据根>/tools` + `<数据根>/packages`，仍做 realpath 与后缀校验 |

`agent-assets.json`、`agent-assets/` 不再读写；历史遗留文件留在磁盘上不影响运行，可手工删除。

---

## 五、风险与取舍

1. **物理改名会污染 `SKILL.md` 与工具导出名的一致性**。技能内部脚本常按相对路径引用自身目录，改名不影响；但 `name` 与目录名不一致会让 `/skill:<id>` 之类按 id 引用的地方变得难读。建议：目录/文件名带前缀，`name` 字段保持原文。
2. **前缀名会进入模型可见面**。工具名出现在 `tool_call` 里，改名后历史会话里旧名字的调用会失效。若要兼容，保留一张 `alias → 现名` 的映射表（旧名解析失败时回退）。
3. **本地目录不是权限边界**。放在 `tools/` 里的工具对全机可见，真正控制「哪个智能体能用」的是服务端绑定。所以不要用前缀去实现隔离，只用来做归属和可读性。
4. **前缀随包 id 变而变**。改 `manifest.id` 等于换一套条目名，旧条目会变成孤儿；迁移时要显式「改名 = 删旧建新」，并提示会影响绑定。
5. **`agentSlug` 截断**。截断后两个包可能撞同一个前缀，冲突策略必须在落盘前就判定，不能靠覆盖。
6. **路径是控制面下发的**。虽然来自已登录用户的工具库，客户端仍按「只在 `tools/` 下、只认 `.js`、软链先解」的规则收紧，不接受任意路径执行。
6. **注册表是新的单点**。它损坏时无法判断归属；所以每次安装都允许「按前缀 + 包内 origin 名」做一次重建（重建只用于修复，不用于日常）。

---

## 六、验收用例

1. 装一个含 2 技能 1 工具的包 → `packages/coding-helper/<版本>/` 下有 `skills/a|b`、`tools/echo.js`，能力中心能看到 3 条只读条目。
2. 用户自建 `coding-helper_echo.js` 后再装同名包 → 安装被拒，报错点出占用方。
3. 装第二个包，技能目录名相同 → 两者各自带自己的前缀，互不覆盖，服务端出现两条不同 `name` 的条目。
4. 更新包，改了技能内容 → 备份到 `.backup`，覆盖，`hash` 更新；删掉一个技能 → 对应目录被删、绑定被摘。
5. 卸载 → 只清本 agent 的条目，用户自建资产与服务端他人绑定不受影响。
6. 断网安装 → 本地落盘成功、同步失败可重试，注册表标记 `pending`，不出现半套绑定。
7. 旧 `packages/` 数据跑一次迁移 → 每个包都变成「一个智能体 + N 个前缀条目」，`prompt.md`、头像、版本号都对上。
8. `node --experimental-strip-types tests/{cpk-install,package-library,package-ui}.test.mjs`：落盘结构、目录扫描、只读条目、配置读写与 ecpkg 路径解析。

---

## 七、明确不做的事

- 不恢复 `.cpk` 双击安装与整包卸载（包不再是一个运行时单位）。
- 不恢复能力中心的「原件 + 副本」两层复制（前缀条目本身就是唯一一份）。
- 不把 `ui/index.html` 的 iframe 配置界面搬回来；配置改成智能体配置页里的表单，值落 `agent-config/<agentSlug>.json`。
- 不让包自己声明内置工具名单。
- 不因为迁移失败阻塞启动：迁移失败只记日志，用户仍可手动把目录拷进 `skills/`、`tools/`。

---

## 八、需要你拍板的三件事

1. ~~**前缀是否真的物理落在文件名/目录名上**~~ **已定：不做物理改名**，工具走 `tool_library.folder` 路径定位，注册名保持包内原名（见 4.8）。
2. **`agentSlug` 用 `manifest.id` 还是服务端智能体的 `agentId`**？两者不一致时以谁为准（影响改 id 时的迁移成本）。
3. **配置值是否需要按 agent 隔离**（`agent-config/<agentSlug>.json`），还是允许同一份配置被多个 agent 共用？