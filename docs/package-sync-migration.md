# 去掉 `POST /api/packages/sync`：智能体 / 工具 / 技能全部按客户端注册

目标：能力中心的智能体不再走 `packages/sync` 专用接口，改为和控制台同一个 CRUD 接口族（`/api/agents`、`/api/library/tools`、`/api/library/skills`），并把注册维度统一到 **clientId**——控制台用户可以按设备查看某台机器上装了哪些智能体、工具、技能。

三条前提：

1. **`.cpk` 是纯客户端概念**，服务端不感知包：不加 `package_id`、不加 `origin=package`，也不该有 `packages/*` 接口。
2. **智能体、工具、技能都按 `clientId` 注册**：`(user_id, client_id)` 是一条数据的作用域；同一账号多台设备各有一份投影。
3. **同一作用域内名字唯一**：`(user_id, client_id, name)` / `(user_id, client_id, agent_id)` 唯一；不再是「全用户唯一」，因此不同设备可以有同名条目。

---

## 一、现状：sync 替客户端做了什么

客户端：`views/chat/syncPackage.ts` → `api/packages.ts` → SDK `client.packages.sync()`，请求体由 `src/shared/packageSync.ts` 的 `packageSyncBody` 拼。

服务端：`internal/logic/agent/package_sync.go` → `internal/repository/package.go`，**单个事务**里：

| # | 语义 | 位置 |
| --- | --- | --- |
| 1 | 按 `agent_id` upsert 智能体（`predefined_mode=none`） | `resolveAgent` |
| 2 | 按 `(user_id, package_id, name)` upsert 工具（`protocol=websocket`、`client_id`、`origin=custom`），删掉本次未声明的旧条目 | `syncTools` |
| 3 | 按 `(user_id, folder)` upsert 技能（`protocol=websocket`、`folder=客户端绝对路径`） | `syncSkills` |
| 4 | 自动补默认预定义内置工具（CodingToolNames 去掉 `write_stdin`）并绑定 | `resolvePredefined` |
| 5 | 重建 `package/selected` 绑定，保留 `manual` | `rebuildToolBindings` |

卸载：`DELETE /api/packages/:packageId` 一次清掉智能体、包内工具、包内技能与绑定。

结论：**幂等与对账全在服务端**，客户端只拼请求体。改成通用接口后，这部分要搬回客户端；而 clientId 维度要补到服务端模型里。

---

## 二、目标形态：一切按 clientId 注册

### 2.1 数据模型

| 表 | 现状 | 目标 |
| --- | --- | --- |
| `agents` | `user_id + agent_id` 唯一；无 client 维度 | 加 `client_id`（size 128，index）；唯一键改 `(user_id, client_id, agent_id)` |
| `tool_library` | 已有 `client_id`（空=共享）；名字无唯一约束 | 唯一键 `(user_id, client_id, name)`（`LOWER(name)` 口径） |
| `skill_library` | 无 `client_id` | 加 `client_id`；唯一键 `(user_id, client_id, name)` |

约定：

- `client_id = ''` 表示**控制台自建或历史共享数据**，对所有设备可见（沿用现有 `tool.ClientID == ""` 的放行规则），也是「未指定设备」的分组。
- 全局预定义工具（`user_id = 0`）仍是 `client_id = ''`，不受本次改动影响。
- 技能 `folder` 是某台机器上的绝对路径，现在被 clientId 圈住，换设备不会再互相覆盖——这一条比上一版方案更干净。

### 2.2 可见性与解析

- 列表（工具 / 技能 / 智能体）：带 `clientId` 时返回「本客户端 + 共享（`''`）」；不带时返回全部（控制台默认视图）。
- 运行期解析智能体：`(user, clientId, agentId)` → 未命中回退 `(user, '', agentId)`（控制台建的共享智能体）→ 再未命中报「智能体不存在」。clientId 取 `chatClientID()` 的结果（请求 > 会话绑定 > 任意在线设备）。
- 定时任务：任务本身已存 `clientId`，tick 上来执行时按任务的 clientId 解析智能体，不要再走「任意在线设备」。
- Git 提交说明：客户端已直接带 `localPrompt`，不查服务端；若要走 agentId，同样按 clientId 解析。

---

## 三、接口与 SDK 字段变化

| 位置 | 现状 | 改为 |
| --- | --- | --- |
| `POST /api/agents` / `PUT /api/agents/:id` | body 有 `agentId/name/...` | 加 `clientId` |
| `GET /api/agents` | 无参 | 加可选 `clientId` |
| `AgentView` | 无 clientId | 加 `clientId` |
| `POST/PUT /api/library/skills` | 无 clientId | 加 `clientId` |
| `GET /api/library/skills` | 无参 | 加可选 `clientId` |
| `LibrarySkillView` | 无 clientId | 加 `clientId` |
| `/api/library/tools` | 已有 clientId（create 写入，update 不写） | `update` 也要能写（或强制沿用原值，但列表/详情一致回传） |
| SDK `SaveAgentInput` / `LibrarySkillInput` / `agents.list()` / `skills.list()` | 无 clientId | 同步加字段；`chengzi-agent-sdk` 升版 |

兼容策略：字段全部可选，缺省按 `''`（共享）处理，老客户端不发也不会报错。

---

## 四、服务端改造明细

### 4.1 模型与迁移
1. `model.Agent` 加 `ClientID`；删旧唯一索引、建 `(user_id, client_id, agent_id)`。
2. `model.SkillLibrary` 加 `ClientID`；建 `(user_id, client_id, name)`。
3. `tool_library` 补唯一索引 `(user_id, client_id, name)`；上线前先清历史重复（脚本出报告，人工确认保留哪条）。
4. 历史数据不强行分配 clientId：`client_id = ''` 归「共享 / 未指定设备」桶。

### 4.2 仓储层
- `AgentRepository` 全部方法加 `clientID` 参数：`List`（`clientID=''` 表示不过滤）、`Load`、`LoadByAgentID`、`LoadVisibleByAgentID`、`Create/Update`（写入 `client_id`）、`agentIDTaken`（作用域改 `(user, client, agentId)`）。
- `LibraryRepository`：`CreateSkill`/`UpdateSkill`/`ListSkills`/`ListVisibleSkills` 加 `clientID`；`CreateTool`/`UpdateTool` 落地重名校验，`UpdateTool` 补写 `client_id`。
- 重名校验统一走「按用户按客户端按名字查重（排除自身）」，返回可读错误（`工具名 demo_lookup 已存在`）。目前完全没有校验，这是新行为。

### 4.3 运行期与调度
- `loadDefinedAgent(userID, clientID, agentID)`，回退链见 2.2。
- `chat_logic` 里 `chatClientID()` 先算 clientId，再解析智能体；**不要把「取任意在线设备」用在智能体解析上**，否则会串到另一台设备的 agent。
- `git_commit_logic.loadAgent` 同样补 clientID（有 `localPrompt` 时不查库）。
- 定时任务 tick 的执行路径按任务的 `clientId` 解析。

### 4.4 控制台
- 三页（智能体 / 工具库 / 技能库）统一加「客户端」筛选：数据源 `GET /api/clients`（`clients` 表已有 `clientName/os/lastOnlineAt`，在线状态取 ClientHub）。
- 列表加「客户端」列；`client_id = ''` 显示为「控制台 / 未指定设备」。
- 智能体页会看到同一包在多台设备上的多行——这是预期，按设备分组展示比合并展示更诚实。

### 4.5 弃用与下线（后续）
`/api/packages/sync`、`DELETE /api/packages/:packageId` 先加 `X-Deprecated` 响应头 + 日志（记 clientId/clientVersion），调用量归零后删 handler、路由、`package_sync.go`、`package.go`、`PackageRepo` 装配，以及 SDK 的 `PackagesResource`；`origin` / `package_id` / `package_version` 字段一并清理。

---

## 五、客户端改造明细

### 5.1 新增文件
- `src/shared/packageProjection.ts`：纯映射 + 同步指纹（node 可直接跑回归）。
  - `projectionTools(pkg, clientId)` → `LibraryToolInput[]`（`protocol:'websocket'`，带 clientId）
  - `projectionSkills(pkg, clientId)` → `LibrarySkillInput[]`（`protocol:'websocket'`，`folder` 为包内技能绝对路径）
  - `projectionAgent(pkg, clientId, toolIds, skillIds)` → `SaveAgentInput`
  - `fingerprintOf(pkg, bindings, clientId)` → 字符串
- `src/renderer/src/api/projection.ts`：`ensureProjection` / `removeProjection`。
- 删除：`src/shared/packageSync.ts`、`api/packages.ts`、`views/chat/syncPackage.ts`。

### 5.2 本地记录（`main/loop/package/store.ts`）
```ts
remote: {
  agentDbId: number
  toolIds: Record<string, number>   // 工具名 -> 库条目 id
  skillIds: Record<string, number>  // 技能名 -> 库条目 id
  clientId: string
  hash: string
  syncedAt: string
} | null
```
`remoteId` 保留一版（= `agentDbId`），卡片徽标与 `setPackageRemoteId` 先不动；sync 下线后再删。

### 5.3 同步算法
```
ensureProjection(pkg, bindings):
  hash = fingerprintOf(pkg, bindings, clientId)
  if pkg.remote?.hash === hash: return {changed:false}      // 短路
  remote = pkg.remote ?? { agentDbId: pkg.remoteId ?? 0, toolIds:{}, skillIds:{} }

  # 0) 同设备跨包重名自查
  for tool/skill of pkg: 若本机其它包已声明同名 → 报错，不覆盖

  # 1) 工具：get -> update / 名字认领 -> create（全部带 clientId）
  # 2) 技能：同上，folder 变化直接 update
  # 3) 默认内置工具：tools.list() 取全局只读条目 id（CodingToolNames - write_stdin）
  # 4) 智能体最后写：agents.get(agentDbId) -> 404 则 agents.list({clientId}) 按 agentId 认领 -> 否则 create
  # 5) 清理本次未声明的旧条目（只动映射里的 id，404 忽略）
  persist(remote + {hash, syncedAt, clientId})
```

要点：
- 顺序「工具/技能 → 智能体」，因为 `replaceBindings` 会校验 `toolIds` 存在性。
- 每轮向目标状态收敛；中途失败下次重跑即可自愈。
- 同包同步单飞（`Map<pkgId, Promise>`），避免进对话页和点上报并发跑两遍。

### 5.4 认领规则（作用域内名字唯一 + 内容比对）
1. 映射里有 id 且 `get` 命中 → 直接用。
2. 名字命中（限本 clientId）且描述/参数一致 → 认领补映射。
3. 名字命中但内容不一致 → 报冲突，不静默覆盖（否则会改掉用户自建条目）。
4. 都没有 → 新建。

### 5.5 卸载
先 `agents.remove(agentDbId)`（内部清绑定），再按 `usedBy<=1` 删工具/技能条目（被别处手动绑定只解绑），最后清本地 `remote`。

---

## 六、语义差异与风险

| # | 风险 | 影响 | 处理 |
| --- | --- | --- | --- |
| 1 | 多请求非原子 | 半途失败留部分条目 | 顺序 + 幂等收敛 + 单飞 |
| 2 | 智能体从「用户唯一」变「每设备一份」 | 控制台出现多行同名智能体；`agentId` 不再全局唯一 | 控制台按 clientId 分组；列表/解析全部带 clientId；回退到共享桶 |
| 3 | 「任意在线设备」回退 | 解析到别的设备的 agent | 智能体解析只认显式 clientId（会话/请求）与共享桶，不用在线设备兜底 |
| 4 | 唯一键变更 | 历史数据可能重复，加索引失败 | 先出报告、清理、再加索引；索引与校验一起上 |
| 5 | 名字校验是新行为 | 用户自建与包内同名会报错 | 错误文案点出占用方；包内冲突在客户端先自查 |
| 6 | 删除级联 | `DeleteTool/DeleteSkill` 会清所有绑定 | 卸载前看 `usedBy`，>1 只解绑 |
| 7 | 预定义工具漏绑 | 服务端侧 `read/write/edit/shell` 全不可用 | 同步强制补默认集合，验收专门测 |
| 8 | 请求量变大 | 进对话页变慢 | 指纹短路，无改动零请求 |
| 9 | 老客户端仍调 sync | 双写 | 过渡期安全（sync 写 client_id 仅工具；其余进共享桶）；日志确认归零后下线 |
| 10 | `clients` 表可能没登记 | 控制台下拉缺设备 | WS 登录时已写 `clients`，确认 desktop 都会连 WS；未登记的设备在列表里以裸 id 兜底展示 |

待决：
1. 是否把「控制台/共享桶（`client_id=''`）」保留为正式概念（建议保留：后台建的智能体不绑设备）。
2. 历史同名数据的清理规则（保留被绑定最多的？加后缀？）——脚本只出报告，人工过一遍。
3. 技能是否二期改 `server` 协议 + `skills.files.upload` 上传正文（去掉本机绝对路径依赖）。

---

## 七、分阶段落地

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| **P0** | 本文档；确认三条前提与「共享桶」概念 | 评审通过 |
| **P1 服务端** | 加 `client_id` 列（agents / skills）、唯一键调整、重名校验、接口与 SDK 加字段、`/api/agents?clientId=`；解析链加 clientId；字段全部可选保持兼容 | 老客户端行为不变；带 clientId 的写入能按设备隔离；控制台能按设备筛选 |
| **P2 客户端** | `packageProjection.ts` + `api/projection.ts` + 记录结构扩展 + 指纹短路 + 冲突自查；上报/启动同步切新函数；旧 `sync` 留在开关后 | 第八节全流程手工验收 |
| **P3 清理** | 删 `packageSync.ts` / `api/packages.ts` / `syncPackage.ts`；测试改名 `package-projection.test.mjs` | 类型检查 + 回归通过，客户端无 `packages.sync` |
| **P4 下线** | 服务端弃用 → 删除路由/逻辑/仓储/`origin`/`package_id`；SDK 移除 `packages` | 服务端无 `packages/sync` |

依赖：P2 依赖 P1（新字段）；P4 依赖 P3 全量发布 + 调用量归零。

---

## 八、验收用例

1. 设备 A 上报包 → 控制台按 A 筛选能看到智能体、工具、技能；切到设备 B 看不到。
2. 设备 B 装同一个包并上报 → 控制台 B 下出现独立一份，A 的不受影响；两边 `folder` 各自正确。
3. 改系统提示/加工具/改参数后再上报 → 只更新 A 自己的条目，B 不动。
4. 设备 A 卸载 → 只清 A 的三类数据；B 仍可用。
5. 同一设备两个包装了同名工具 → 上报被拦，报错点出占用方。
6. 控制台改名/改 ID 后再上报 → 按 `agentDbId` 更新成功；ID 在**同设备**被占用才报 `ErrAgentIDTaken`。
7. 会话在设备 B 上跑设备 A 的 agentId → 明确报「智能体不存在」或回退到共享桶，不串到 A 的条目。
8. 定时任务在 B 上执行 A 创建的任务 → 按任务里的 clientId 解析（预期报不存在，提示重新选智能体）。
9. 断网中途失败 → 下次上报收敛，无重复。
10. 未登录 / 服务端未升级 → 可读提示，不写坏本地记录。
11. `npm run typecheck`、`node --experimental-strip-types tests/package-projection.test.mjs`。

---

## 九、服务端改动清单（按文件）

- `internal/model/agent.go`：`Agent.ClientID`、`SkillLibrary.ClientID`；索引 tag 调整。
- `internal/repository/agent.go`：`List/Load/LoadByAgentID/LoadVisibleByAgentID/Create/Update/agentIDTaken` 加 clientID。
- `internal/repository/library.go`：技能增删改查加 clientID；工具/技能重名校验；`UpdateTool` 补 client_id。
- `internal/logic/agent/mutate_logic.go` + `normalize.go`：`SaveAgentReq.ClientID`，作用域校验。
- `internal/logic/agent/library_logic.go`：`LibrarySkillReq.ClientID`，视图回传。
- `internal/logic/conversation/chat_logic.go`、`git_commit_logic.go`：解析链带 clientId。
- `internal/logic/schedule/*` + tick 执行：按任务 clientId 解析。
- `internal/handler/agent/*_handler.go`：query/body 解析 clientId；`ListSkillsHandler` 透传。
- `web/src/views/console/agents|library`：客户端筛选与列；`api/defined-agent.ts`、`api/library.ts` 加参数。
- `internal/repository/package.go`、`package_sync.go`（P4 删除）。
- SDK：`protocol.ts` 类型 + `agents/skills/tools` 资源方法签名 + 版本。
