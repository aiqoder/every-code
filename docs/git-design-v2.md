# 编辑器 Git 能力全景规划（v2）

> 日期：2026-11-22
> 前置：`docs/git-design.md`（v1 面板草案）、`docs/git-ui.html`（面板原型）
> 本次补的核心：**编辑器内嵌层**——行内 blame、悬停提交卡片、行级 diff 标记、状态栏。截图里的能力（鼠标停在某行 → 弹出「作者 / 时间 / 提交说明 / hash / Changes added」卡片）在 v1 里没有，v2 把它列为 P0。

## 1. 现状盘点

| 事实 | 位置 | 对方案的影响 |
| --- | --- | --- |
| 现在只有一个 git 能力：读 origin 地址 | `src/main/loop/agent/git.ts`（`gitRemoteOf`，53 行） | 可复用的只有「`execFile` + 探测 git 是否安装 + 缓存」这套壳，其余全新建 |
| 编辑器是 CodeMirror 6，不是 Monaco | `components/devedit/CodeEditorPanel.vue`（1105 行） | 没有现成 blame/peek 组件，必须自己做 `gutter` + `GutterMarker` + 浮层；好处是体积不增加 |
| IPC 已有成熟范式：白名单通道 + 根目录越界守卫 | `src/main/loop/editorFs.ts`、`src/preload/index.ts`（`window.api.editor`） | git 通道照抄这套：只暴露结构化动作，不把命令字符串从渲染层透传 |
| 已有通用锚定浮层 | `components/ui/useAnchoredPop.ts` | blame 卡片直接复用，不必新写定位逻辑 |
| 编辑器是「多标签 + 文件树 + 浮窗」结构 | `CodeEditorPanel.vue` / `DevOverlay.vue` | 状态栏可挂在编辑器底部，源代码管理面板作为浮窗新 rail 入口 |
| 面板 UI 已有原型 | `docs/git-ui.html`（947 行，含变更/冲突/硬重置确认） | v2 不再重画，直接按原型落地 |

结论：**不引 libgit2 / isomorphic-git，调用本机 git CLI**（与 v1 一致）。新增成本集中在三处：主进程的执行与解析层、CodeMirror 的 blame 渲染、blame 的性能与缓存。

## 2. 功能全景（四层）

「完整」的边界：P0+P1 覆盖日常 95%；P2 是历史手术与团队协作；P3 单独立项。

### L0 · 仓库与执行层（所有功能的地基）

| 能力 | 说明 | 阶段 |
| --- | --- | --- |
| 仓库发现 | `rev-parse --show-toplevel / --git-dir / --is-bare-repository`；worktree 的 `.git` 是文件也要认 | P0 |
| 环境探测 | git 版本、`user.name/email`、默认分支、是否 detached HEAD | P0 |
| 串行执行队列 | 每仓库一条队列，读写分级（只读并发、写串行），避免 `index.lock` 打架 | P0 |
| 能力探测 | 版本过低时禁用对应功能（如 `--porcelain=v2` 需 2.11+） | P1 |

### L1 · 编辑器内嵌层（截图所在层，本次重点）

| 能力 | 交互 | 阶段 |
| --- | --- | --- |
| 行内 blame | 左侧 gutter 每行显示「作者缩写 · 相对时间」，颜色按作者哈希取色 | P0 |
| 悬停提交卡片 | 鼠标移入 gutter 或行首标记 → 卡片：作者 / 相对时间 / 绝对时间 / 提交说明 / hash / 操作按钮 / 本文件增删统计 | P0 |
| 行级 diff 标记 | gutter 用 `+ / ~ / −` 标出相对 HEAD（或相对暂存区）的改动行 | P0 |
| 状态栏 | 当前分支、↑ahead ↓behind、变更数、冲突数、git 版本 | P0 |
| 上一处 / 下一处更改 | 快捷键跳到下一个 diff 块，光标处显示「第 3/7 处」 | P1 |
| 文件历史 | 当前文件的提交列表（跟随重命名 `--follow`），点开看该提交对本文件的 diff | P1 |
| 行历史 | 选中行 → `git log -L` 逐行演化，或跳到 blame 的 `previous` 版本 | P1 |
| 打开某提交的版本 | 只读虚拟标签 `file@rev`，用于对比/回滚 | P1 |
| 远程链接 | 在 GitHub/GitLab/Gitee 打开该提交、该文件、该行 | P2 |
| 右键菜单 | Blame this line / Show file history / Copy hash / Revert this hunk / Open commit | P1 |

### L2 · 源代码管理面板（「提交代码」的主战场）

| 分组 | 能力 | 阶段 |
| --- | --- | --- |
| 变更 | status 分组（未暂存 / 已暂存 / 冲突 / 未跟踪）、文件级 stage / unstage / discard、hunk 级 stage（`git apply --cached`） | P0（hunk 为 P1） |
| 提交 | 信息框、`commit -F -`（stdin 传信息，避开引号与换行）、amend、空提交、sign-off、hooks 输出原样回显 | P0 |
| 分支 | 按工作区（worktree）分组的本地分支、创建（弹窗）、切换、重命名、删除、设置上游、ahead/behind | P0 |
| 工作区 | `worktree list`，显示目录/占用分支，移除工作区、prune 清理失效登记；被占用的分支不提供删除入口 | P0 |
| 远程 | fetch、pull（弹窗选择远端与分支 + ff-only / merge / rebase 三策略）、push、`push -u`、`--force-with-lease` | P0 |
| 历史 | log 分页 + 拓扑图 + 提交详情（作者/父提交/文件统计）+ 提交 diff | P0（图 P1） |
| 储藏 | save（默认 `--include-untracked`）/ list / apply / pop / drop，变更页顶部有一键「储藏改动」 | P1 |
| 标签 | 轻量/附注、创建、删除、推送 | P1 |
| 合并 / 变基 | merge（ff / no-ff / squash）、rebase、continue / abort / skip、冲突工作台 | P1 |
| 撤销类 | reset（soft/mixed/hard）、revert、restore、cherry-pick | P2 |
| reflog | 时间线视图，硬重置后的找回入口 | P2 |

### L3 · 冲突与手术

| 能力 | 阶段 |
| --- | --- |
| 冲突工作台：左 ours / 中 base / 右 theirs + 结果编辑区，逐块采用或整体取一侧 | P1 |
| 进行中的操作横幅（MERGE_HEAD / rebase-merge / rebase-apply / CHERRY_PICK_HEAD） | P1 |
| 交互式变基（pick / reword / squash / fixup / drop 排序） | P2 |
| 提交签名（GPG / SSH） | P2 |

### L4 · 另立项

submodule、worktree、LFS、sparse-checkout、filter-repo——UI 语义和失败模式完全是另一套，不放进首版。

## 3. L1 关键设计：行内 blame 与悬停卡片

### 3.1 数据从哪来

一次 `git blame --line-porcelain -- <rel>`，解析出每行的 `author / author-mail / author-time / author-tz / summary / previous <oid> <path>`。要点：

- 用 `--line-porcelain` 而不是 `--porcelain`：每行都带完整头，解析简单、不依赖跨行状态。
- 参数固定加 `-w`（忽略空白）、`-M`（检测移动）、`-C`（检测复制），减少「一行改动导致整段归属漂移」。
- **工作区未提交的行**不属于任何 commit：blame 输出里这些行也会带 oid，要靠 `git diff HEAD -- file` 找出「工作区改动行区间」，把这些行覆盖成「You, n 秒前 · 未提交的更改」。
- 大文件（>8000 行）不整文件 blame：先 `git blame -L 可视区起止` 拿首屏，滚动的空闲时段再补段。整文件首屏超过 300ms 就自动降级为分段模式。
- 缓存键：`(repo, rel, HEAD oid, mtime+size, blame flags)`。命中直接渲染；保存文件或切分支时失效。

### 3.2 编辑时不重新 blame

文件一旦 dirty，逐次击键重跑 blame 会直接拖垮编辑器。做法：用 CodeMirror 的 `transaction.changes.mapPos` 把 blame 行数组跟着变更做行级映射，新插入的行标记为「未提交」。只在「保存成功 / 切标签 / 面板可见」时重新拉取。

### 3.3 渲染

- 每行一个 `GutterMarker`，DOM 只放一个 60–90px 的文本框，内容为 `作者缩写`（窄屏）或 `作者 · 相对时间`（宽屏）；颜色从 `hash(author) → 8 个固定色相`。
- 添加同一 commit 的连续行合并成块：gutter 上只在该块首行画文字，其余行用同色竖线，视觉噪点少一半。
- 未提交行用中性灰 + 虚线竖线，和已提交行区分。
- gutter 只渲染视口内的行（CM6 gutter 本身按视口渲染，但 `markers` 是 `RangeSet`，8000+ 行时要在 `StateField` 里一次性 build，不要每次滚动重建）。
- 鼠标：`gutter` 的 `domEventHandlers.mouseenter` 拿到行号，交给 `useAnchoredPop` 弹卡片；鼠标移入卡片本身保持打开（延迟 150ms 关闭），移开两者才关。

### 3.4 卡片内容（对应截图）

```
┌──────────────────────────────────────────────────┐
│ You · 2 days ago (Nov 19, 2026 3:49 PM)          │  ← 作者 + 相对/绝对时间
│ feature: 新增工作区与定时任务体系，重构代理与包管理 │  ← 提交说明首行
│   • 新增工作区/标签导航、目录侧栏与工作区存储      │  ← body 列表，最多 5 行
│   • 定时任务改为服务端调度                         │
│  3e18cb5  ⧉  ⎇  ⌕  ◎ Explain  ⋯                 │  ← hash + 复制/查看提交/文件历史/发给 AI/更多
│ ───────────────────────────────────────────────── │
│ ⧉ Changes added in 3e18cb5      src/main/agent.ts │  ← 本文件在该提交的 +/− 统计，点击看该提交 diff
└──────────────────────────────────────────────────┘
```

按钮逐个落地：

| 按钮 | 行为 | 阶段 |
| --- | --- | --- |
| 复制 hash | 写剪贴板，toast 反馈 | P0 |
| 查看提交 | 打开历史面板并定位该提交，中栏显示该提交对本文件的 diff | P0 |
| 文件历史 | 打开当前文件的历史列表 | P1 |
| Explain | 把「文件 + 行 + 提交说明 + diff」编成 context block 送进对话（复用 `add-context` 通道） | P1 |
| ⋯ | Copy remote link / Open on GitHub / Blame previous revision / Copy message | P2 |

**多行选择**：选中 3 行时卡片聚合为「3 行 / 2 个提交」，列出每个提交一行，点击各自展开。这一点比 GitLens 简洁，也够用。

### 3.5 行级 diff 标记

- 基线两档：`HEAD`（文件整体改动）和「暂存区」（`git diff --cached`），用编辑器底部小切换器选择，默认 HEAD。
- `git diff -U0 --no-color -- <rel>` 解析 `@@ -a,b +c,d @@`，得到新文件行区间 → `Decoration.line` 加 `cm-git-added / cm-git-modified / cm-git-deleted` 背景 + gutter `+ ~ −`。
- 删除行没有新行号（`d=0`），在 Hunk 起点行画一个「−N」的折叠标记，点开看被删内容。
- 与行内 blame 共用一个 gutter，垂直分成两列（左侧 4px 状态条 + 右侧文字），避免 gutter 数量膨胀。

## 4. 面板（L2）与 v1 的差异

v1 的三栏布局照用，只改三处：

1. **左侧 rail 增加「源代码管理」入口**，与文件树、搜索并列；面板未打开时，状态栏的分支徽标点击也能拉起。
2. **提交框默认不勾选任何变更**（v1 同），但增加「按文件勾选后自动带入上次提交的信息前缀」（可选开关）。
3. **冲突与危险操作走独立模态**（照原型），硬重置 / clean / 强推给「输入 hash 前 7 位」的确认词。

## 5. 架构与 IPC

```
main/src/main/loop/git/
  runner.ts      execFile/spawn 封装：参数数组、cwd、env、stdin、超时、进度、取消
  repo.ts        仓库探测、版本探测、HEAD/上游
  status.ts      status --porcelain=v2 -z --branch → 结构化
  diff.ts        diff -U0 解析、hunk 结构、apply --cached
  blame.ts       --line-porcelain 解析 + 区间覆盖 + 分段
  log.ts         log --format 自定义、分页、-L 行历史、--follow
  branch.ts / remote.ts / stash.ts / tag.ts / commit.ts / merge.ts
  guard.ts       备份引用 refs/backup/<ts>、clean 预览、强推保护
shared/git.ts    类型 + 通道常量
```

执行约定（沿用 v1，补充三条）：

- `execFile('git', args, {cwd, env, timeout, maxBuffer})`，绝不拼 shell；文件参数前必带 `--`。
- `env`：`GIT_TERMINAL_PROMPT=0`、`LC_ALL=C`、只读命令加 `GIT_OPTIONAL_LOCKS=0`、`core.quotepath=false`。
- 提交信息走 `spawn` 的 stdin（`commit -F -`），避免引号、换行、超长信息出错。
- 超时：本地 30s；fetch/push/pull 不设超时但可取消（向进程组发 SIGTERM）；输出上限 8MB，超出截断并提示。

IPC 契约（新增部分加粗）：

```ts
git:repo         (root) → { isRepo, gitDir, head, branch, upstream, ahead, behind, detached, bare, version }
git:status       (root, { untracked }) → { staged[], unstaged[], conflicted[], ahead, behind }
git:diff         (root, { rel, base: 'HEAD'|'index', context }) → { hunks[], binary }
git:stage / git:unstage / git:discard / git:applyHunk
git:commit       (root, { message, amend, signoff, only? }) → { oid, hooks[] }
git:log          (root, { limit, skip, path?, follow? }) → { commits[], hasMore }
git:commitDetail (root, oid) → { meta, files[], stat }
git:fileHistory  (root, rel) → { commits[] }
git:lineHistory  (root, rel, start, end) → { commits[], diffs[] }
git:blame        (root, rel, { range?, flags }) → { lines[], uncommitted[], truncated }
git:blameAt      (root, oid, rel, line) → { meta, diff }        // blame previous 跳转
git:showFile     (root, rev, rel) → { content, binary }
git:branch / git:remote / git:merge / git:stash / git:tag / git:reset / git:revert
git:progress     (event) → { phase, percent, text }
```

统一数据形态 `GitFileStatus { rel, index, worktree, kind, staged, added, deleted, conflict? }`，直接消费 porcelain v2，不猜。

**渲染层安全**：所有 `rel` 经主进程 `inside(root, rel)` 守卫（复用 `editorFs.ts` 的写法），越界、绝对路径、`..` 一律拒绝；动作是白名单枚举，不存在「执行任意 git 子命令」的通道。

## 6. 性能与体验指标

| 场景 | 指标 |
| --- | --- |
| 打开 5 万文件仓库的变更面板 | 首屏 status < 1.5s |
| 打开 2 万行文件的行内 blame | 首屏 < 300ms，超出自动分段 |
| 悬停出卡片 | < 50ms，无网络请求 |
| 连续输入 100 字符 | 零 blame 重算，只做行映射 |
| 切分支 / 保存后刷新 | 状态增量更新，不整树重建 |

## 7. 分期

| 阶段 | 范围 | 估时 | 验收 |
| --- | --- | --- | --- |
| **P0** | 执行层 + repo/status/diff/commit/log/branch/remote + 变更面板 + 提交 + 状态栏 + 编辑器行级 diff 标记 + **行内 blame 与悬停卡片** | 5–7 天 | 「看变更 → 改 → 提交 → 推送」全程不用命令行；任意打开的文件能看到每行作者与提交卡片 |
| **P1** | hunk 级 stage、并排 diff、拓扑图、文件/行历史、上一处下一处、stash、tag、merge/rebase + 冲突工作台、blame 分段与增量 | 4–6 天 | 冲突可全程在面板解决；万行文件滚动不掉帧 |
| **P2** | reset/revert/restore/cherry-pick、reflog、交互式变基、远程链接与 PR 入口、Explain 送 AI、签名 | 4–5 天 | 历史手术可恢复；与团队工作流对齐 |
| **P3** | submodule、worktree、LFS、sparse-checkout | 另立项 | — |

依赖顺序：`runner → repo/status → blame/diff → 编辑器内嵌 → commit/面板 P0`；P1 的冲突工作台依赖 merge 的冲突态解析。

## 8. 风险与不做

- **blame 性能是最大不确定项**：先用真实仓库（大文件 + 长历史）压测再定分段阈值，不要凭感觉设。
- **输出解析随版本漂移**：只用 `-z` / `--porcelain=v2` / `--format` 自定义分隔符 / `--line-porcelain`；解析失败时原样展示并上报，不静默错乱。
- **交互式命令需要 TTY**：`add -p`、`rebase -i` 一律不用；hunk 走 `apply --cached` 补丁，交互变基走脚本化 `sequence.editor`。
- **凭据**：不内嵌密码框，依赖 SSH agent 与系统 credential helper；HTTPS + 2FA 给「在浏览器完成授权」的提示。
- **不做（首版）**：内置合并编辑器的行级手工编辑、LFS 指针处理、子模块嵌套状态、Git 图形化配置编辑器。
- **AI 结合保持可选**：commit message 生成、diff 解释只作为按钮，且只在显式点击时把补丁发往服务端；不随仓库状态自动上传。

## 9. 提交说明生成（后台配置智能体）

- **入口**：提交框尾部图标按钮。只有点击才发请求，不点不传任何 diff。
- **智能体**：不在代码里内置提示词。管理员在后台新建/复用一个全局智能体并写好系统提示词，客户端在「设置 - 通用 - 提交说明智能体」里选择；选过之后记在本地，每次生成用它的 `agentId`。没手动选时优先命中后台约定标识 `git-engineer`，都没有就提示去配置。生成不建会话、不落聊天消息。
- **取哪部分改动**：暂存区非空时按暂存区（即将提交的内容）；暂存区为空时按工作区全部改动，未跟踪文件用 `--no-index` 补成「全新增」。逐文件复用已有 diff 解析，补丁总量上限 60k 字符，超出标记截断。
- **服务端接口**：`POST /api/git/commit-message`。服务端按 `agentId` 取该智能体的系统提示词（找不到或提示词为空时直接报错，不静默兜底）；模型沿用客户端记录的 `everycode.modelId`，没传时取该账号可用列表里的第一个。
- **输出清理**：去掉代码块围栏、引导语与首尾引号，只保留提交说明本身；正文里的行尾空白一并清掉。
- **失败处理**：读取改动失败、暂存区与工作区都为空、服务端未更新（404）都直接提示，不静默回填半成品。
