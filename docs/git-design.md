# 编辑器 Git 全功能 · 设计方案（v1 草案）

> 日期：2026-11-21
> 涉及仓库：`every-code`（Electron 桌面端）
> 配套 UI 原型：`docs/git-ui.html`（浏览器直接打开，示例数据）
> 关联模块：`src/main/loop/editor*`（编辑器）、`src/renderer/src/components/devedit/*`（开发浮窗）

## 1. 目标与原则

把 Git 做成编辑器的**一等公民**：左边是变更/分支/历史，中间是 diff，右边是提交与同步，常用操作不离开浮窗，危险操作有护栏。

四条原则：

1. **调用本机 git CLI，不引 libgit2 / isomorphic-git。** 全功能、行为与命令行完全一致、体积零增加；代价是要认真解析输出，用 `-z` 和固定 `--format` 规避。
2. **主进程独占执行，渲染层只发结构化请求。** 不把 `git` 命令字符串从渲染层透传下去（那是任意命令执行漏洞），只开放白名单动作。
3. **每个动作可解释、可撤销、可中断。** 破坏性操作先备份再执行；长操作有进度和取消；失败给原始 stderr 而不是"操作失败"。
4. **大仓库优先。** 状态轮询去抖、diff 懒加载、log 分页、进度流式，单仓库命令串行队列（避免 `index.lock` 打架）。

## 2. 能力矩阵

| 分组           | 能力                                                                                                                                                | 阶段                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 仓库           | 打开/识别仓库、初始化、克隆、仓库信息（HEAD、上游、git 版本、bare 检测）                                                                            | P0                                     |
| 工作区         | status（含未跟踪、重命名、冲突态）、文件级 / 目录级 stage/unstage/discard、按 hunk stage/unstage、clean 预览、面板内忽略（不写 .gitignore，可恢复） | P0 / P1（hunk）                        |
| 提交           | commit、commit --amend、空提交、sign-off、提交模板、hooks 输出回显                                                                                  | P0                                     |
| 历史           | log（分页 + 拓扑图）、提交详情（作者/时间/parents/文件统计）、commit diff、文件历史、reflog                                                         | P0 / P1（文件历史、reflog）            |
| 分支           | 列表（本地/远程）、创建/切换/重命名/删除、上游设置、ahead/behind                                                                                    | P0                                     |
| 合并 / 变基    | merge（ff / no-ff / squash）、rebase（普通）、abort/continue、冲突工作台                                                                            | P1                                     |
| 交互式变基     | pick / reword / squash / fixup / drop 排序编辑器                                                                                                    | P2                                     |
| 远程           | remote 增删改、fetch、pull（ff/rebase 策略）、push、push --force-with-lease、prune                                                                  | P0 / P1（多远程）                      |
| 标签           | 列出、轻量/附注创建、删除、推送单个标签                                                                                                             | P1                                     |
| 储藏           | save/list/apply/pop/drop/show                                                                                                                       | P1                                     |
| 撤销类         | reset（soft/mixed/hard）、revert、restore（文件/路径）、cherry-pick                                                                                 | P1 / P2（cherry-pick）                 |
| **编辑器内联** | 行内 blame 注解（作者 + 相对时间）、悬停提交卡片、行内变更指示条（新增/修改）、行/文件右键 Git 菜单、提交历史跳转定位                               | **P0**（blame 卡片）/ P1（变更指示条） |
| 诊断           | 文件/行历史、diff --stat、`fsck` 浅检查、blame 忽略空白行/忽略修订                                                                                  | P1                                     |
| 高级           | submodule、worktree、LFS、GPG 签名、hooks 管理                                                                                                      | P2（单独立项）                         |

"全功能"的现实边界：**P0+P1 覆盖日常 95% 的工作流；P2 补齐团队协作与历史手术；submodule/worktree/LFS 不放进首版**，因为它们的 UI 语义和失败模式完全是另一套。

## 3. 架构

```
renderer（Vue）
  DevOverlay 新增 git 面板
    ├─ GitStatusPanel   变更列表（staged/unstaged/冲突）
    ├─ GitDiffView      unified / side-by-side，hunk 操作
    ├─ GitCommitBox     信息、amend、提交
    ├─ GitHistoryView   log + 拓扑图 + 提交详情
    ├─ GitBranchPanel   本地/远程/新建/切换
    ├─ GitStashPanel / GitTagPanel
    ├─ GitConflictView  三方合并工作台
    └─ 编辑器内联（挂进 CodeEditorPanel 的 CodeMirror）
        ├─ blameExtension.ts   状态字段 + 行注解 decoration + hover 卡片
        └─ BlameCard.vue       悬停提交卡片（作者/时间/信息/哈希/操作）
        │  IPC（类型化，白名单）
        ▼
main（Node）
  src/main/loop/git/
    ├─ runner.ts     execFile 封装：参数数组、超时、env、进度解析、取消
    ├─ repo.ts       仓库探测、版本探测、能力探测
    ├─ status.ts     status --porcelain=v2 -z → 结构化
    ├─ diff.ts       diff / numstat / hunk 解析
    ├─ image.ts      图片二进制：HEAD/暂存区/工作区两侧取字节，转 data URL 对比
    ├─ log.ts        log --format 自定义 + 拓扑排序分页
    ├─ branch.ts / remote.ts / stash.ts / tag.ts
    ├─ commit.ts     add/commit/amend/hooks 输出
    ├─ merge.ts      merge/rebase/冲突态探测/continue/abort
    ├─ blame.ts      blame --porcelain -z 解析、行→提交映射、缓存
    ├─ inline.ts     工作区 vs HEAD 的行级变更（新增/修改指示条）
    └─ guard.ts      破坏性动作备份 + 引用快照
```

**执行层约定**

- 一律 `execFile('git', args, { cwd, env, timeout, maxBuffer })`，绝不拼 shell 字符串；路径参数作为数组元素传入。
- `env`：`GIT_TERMINAL_PROMPT=0`、`LC_ALL=C`（输出稳定解析）、`GIT_OPTIONAL_LOCKS=0`（只读命令不抢锁）。
- 每个仓库一条串行队列；读写命令分级：只读可并发，写命令排队。
- 超时：本地命令 30s；fetch/push/pull 无超时但可取消（向进程组发 SIGTERM）。
- 输出上限 8MB，超出截断并在 UI 标注"输出已截断"。

**IPC 契约（节选）**

```ts
git:repo            (root) → { isRepo, gitDir, head, branch, upstream, detached, bare, version }
git:status          (root, { includeUntracked }) → { staged[], unstaged[], conflicted[], ahead, behind }
git:diff            (root, { rel, staged, context }) → { hunks[], binary, modeChange }
git:imageDiff       (root, { rel, staged, against }) → { before, after, beforeLabel, afterLabel }（图片二进制取两侧原始字节，data URL 并排对比）
git:stage           (root, { rels }) / git:unstage / git:discard / git:applyHunk
git:commit          (root, { message, amend, signoff }) → { oid, hooks[] }
git:log             (root, { limit, skip, path? }) → { commits[], hasMore }
git:commitDetail    (root, oid) → { meta, files[], stat }
git:branch          (root, { action: 'list'|'create'|'switch'|'rename'|'delete', ... })
git:remote          (root, { action: 'list'|'add'|'set-url'|'remove'|'fetch'|'pull'|'push', ... })
git:merge           (root, { action: 'merge'|'rebase'|'continue'|'abort'|'skip', ... })
git:stash / git:tag / git:reflog / git:reset / git:revert
git:blame           (root, rel, { ignoreWhitespace, range? }) → { lines: BlameLine[], tracked }
git:blameCommit     (root, oid) → 提交详情（卡片上点按再懒加载，复用 commitDetail）
git:inlineChanges   (root, rel) → { added: number[], modified: number[] }  // 工作区 vs HEAD
git:progress        (event) → { phase, percent, text }   // fetch/push 流式
```

**数据形态**：统一 `GitFileStatus { rel, index, worktree, kind: 'M'|'A'|'D'|'R'|'U'|'?', staged, added, deleted, conflict? }`，直接消费 `status --porcelain=v2 -z`，不猜。

blame 行类型（行号从 1 开始，与编辑器一致）：

```ts
interface BlameLine {
  line: number
  oid: string // 完整哈希；未提交行为 null
  author: string
  authorMail: string
  authorTime: number // 毫秒时间戳
  summary: string // 提交标题首行
  // 以下字段卡片展开时按需回填，列表请求可先不带
  body?: string
  files?: number
  additions?: number
  deletions?: number
}
```

## 4. 关键流程

### 4.1 变更与提交

```
打开面板 → git:status（去抖 300ms）→ 分组渲染
  ├ 点复选框 → git:stage { rels } → 乐观更新 + 失败回滚 + 原始 stderr
  ├ 文件行 / 目录行悬停「+」→ 该文件或整目录（含所有层级）一次性暂存
  ├ 点文件名 → git:diff（懒加载，按 hunk 解析）
  └ 写信息 → git:commit → 刷新 status + log，清空输入框
```

- 默认不勾选任何变更，明确让用户决定提交范围。
- 目录行暂存走 `git add -A -- <dir>`，已暂存目录同理 `restore --staged`；被忽略的项不参与「全部暂存」。
- **面板内忽略**：文件/目录行悬停「忽略」只把路径写进面板本地的显示清单（按工作目录存 localStorage），不改 .gitignore、不改 git 忽略规则；列表底部「已忽略」可逐条或全部恢复。已暂存的内容不能忽略（那是准备提交的范围）。
- hooks 输出（pre-commit / commit-msg）原样回显在提交框下方，失败不吞。
- amend 只在 HEAD 有提交时可用；amend 后提示"已改写历史，推送需要 force-with-lease"。

### 4.2 拉取与冲突

```
pull --ff-only（默认）→ 失败提示可切换 merge/rebase 策略
merge/rebase 冲突 → 探测 .git/MERGE_HEAD / rebase-merge|rebase-apply
  → 顶部横幅：进行中的操作 + Continue/Abort/Skip
  → 冲突文件进 GitConflictView：
      左 ours | 中 base | 右 theirs，下侧结果编辑器
      逐块「采用左/右/两者」，或整体 ours/theirs
      → 保存 → git add → git merge --continue / git rebase --continue
```

- 不做自动合并决策；冲突文件保存后必须显式 `add`。
- rebase 中途允许 abort；`continue` 前先校验无未解决项（`git diff --check` + 冲突文件扫描）。

### 4.3 推送

- 默认 `push`；上游不存在时提示"是否 `push -u origin <branch>`"。
- 非快进时**不自动 force**：展示远端新提交，给 `--force-with-lease` 按钮并二次确认。
- 受保护分支（可配置）禁止强推。

### 4.4 破坏性操作护栏

| 操作                         | 护栏                                                    |
| ---------------------------- | ------------------------------------------------------- |
| `reset --hard`               | 备份当前 HEAD 到 `refs/backup/<timestamp>` + 输入确认词 |
| `clean -fd`                  | 先 `-n` 预览清单，确认后执行                            |
| `branch -D` / `push --force` | 二次确认，展示将丢失的提交                              |
| 丢弃工作区修改               | 自动 `git stash create` 生成备份引用，提示恢复命令      |

### 4.5 编辑器内联 Blame（行内注解 + 悬停卡片）

对标 VSCode：聚焦某行时行尾（或行号旁）显示「作者 · 相对时间」，鼠标移入弹出提交卡片。这是打开文件后最先看到的 Git 信息，不依赖打开 Git 面板。

**注解呈现**

- 每一行右侧灰色注解：头像（邮箱 hash 首字母/头像兜底）+ 作者名 + 相对时间（`2 days ago`）；自己的提交标注 `You`。
- 三种位置可在设置切换：**行号旁 gutter 栏**（默认，不挤压代码）/ **行尾**（VSCode 风格）/ **关闭**。
- 当前活动行、鼠标悬停行的注解提亮；同一提交的相邻行合并显示，避免满屏重复文字。
- 未提交行：工作区已改但未提交的行不显示历史作者，注解位显示「未提交」占位；未跟踪文件整体不跑 blame。

**悬停卡片（移入注解或该行弹出）**

卡片内容自上而下：

1. 头像 + 作者名 + 相对时间 + 绝对时间（`Nov 19, 2026 3:49 PM`）。
2. 提交标题（加粗）+ 正文（折叠超长，可展开）。
3. 短哈希（可复制）+ 变更文件数 / 增删行数。
4. 操作按钮：复制完整哈希、在历史面板定位该提交、在外部仓库页面打开（按 remote URL 拼 commit 链接）、`Explain`（接现有 agent 解释这段改动）、查看上一个提交。

**交互细节**

- 触发：鼠标悬停注解区或该行 → 延迟 ~150ms 弹出；卡片跟随行位置，不超出编辑器视口。
- 闭合：鼠标移出卡片与该行、滚动、切换文件、编辑器失焦、切换 tab 即关闭；卡片内部悬停不关闭。
- 卡片上的提交统计/正文默认不随 blame 一起返回，点按卡片时再 `git:blameCommit`（复用 `commitDetail`）懒加载。

**数据流与缓存**

```
打开/切换文件 → 150ms 去抖 → git:blame(root, rel)
  ├─ 非仓库 / 未跟踪 / 二进制 → 不挂 blame 扩展
  ├─ 主进程 git blame --porcelain -z [--ignore-ws] → 行→提交映射
  └─ 按 rel + 文件 mtime/hash 缓存；保存或外部改动后失效重算
```

- 文件有**未保存改动**：blame 只对磁盘上已保存内容负责；脏行由 `git:inlineChanges` 标注为本地修改，不强行对齐内存里的新行。
- 编辑导致行号漂移：`docChanged` 后保守失效当前文件 blame 并在停止输入后重算；P2 再做基于 diff 的行映射对齐。

**CodeMirror 落点（`CodeEditorPanel.vue`）**

- 新增独立 `Compartment`（`blameComp`），随文件是否可 blame 动态开关，不影响现有 `langComp / themeComp`。
- 状态字段保存 `行号 → BlameLine` 映射；注解用行 decoration（gutter widget 或行尾 DOM widget）渲染。
- 卡片用 `hoverTooltip`（`@codemirror/view`）实现，tooltip 内挂 `BlameCard.vue`；按钮回调经 preload 的 `window.api.git` 发 IPC。
- 与现有 ⌘click 跳转定义、选区浮动按钮共存，事件优先级不冲突。

**性能与边界**

- blame 只对当前可见文件；超大文件按可视行区间分段请求，不全量解析。
- 提供「忽略空白改动」开关（`-w`）；解析失败降级为不显示注解，不报错打断编辑。
- 非 git 仓库、文件被 `.gitignore` 忽略、无提交历史时，注解区静默隐藏。

### 4.6 其他常用交互（随 P0/P1 顺带落地）

- **提交信息辅助**：标题长度校验（>50 字提示）、conventional commit 前缀建议（feat/fix/docs/…）、可回填最近一次提交消息；正文与标题分两行。
- **忽略文件**：文件树/变更项右键「加入 .gitignore」（按相对路径写入）；提供 .gitignore 编辑入口。另有一套「面板内忽略」只影响变更列表显示、不写 .gitignore，已随 4.1 落地，两者互不替代。
- **历史搜索**：历史列表支持按提交消息、作者、文件路径过滤。
- **外部链接**：从 remote URL 推断 GitHub/GitLab/Gitea 网页地址，卡片/历史项可「在浏览器打开提交/文件」。
- **状态栏**：底部常驻当前分支、ahead/behind、变更数、冲突数（现有布局底部条已留位）。
- **多仓库**：识别工作区内嵌套的子仓库/多根，状态栏标注当前文件所属仓库；嵌套状态展示从简，深层操作不做。
- **头像兜底**：邮箱 gravatar 拉取失败或无网络时，用作者名首字母色块兜底，不阻塞卡片渲染。

### 4.7 行内变更指示条（P1）

编辑器 gutter 最左/最右一条细色带，标注工作区相对 HEAD 的行状态：绿色新增、蓝色修改（删除行在相邻行上方标记）。数据来自 `git:inlineChanges`（`git diff --numstat` + 补丁行号映射），随 status 刷新；与 blame 注解分属两套 decoration，可独立开关。

## 5. 交互布局（详见原型 `docs/git-ui.html`）

```
┌ 顶部：仓库 every-code ▾   main ↑2 ↓1    变更/历史/分支/储藏/标签   Fetch Pull Push  ⋯ ┐
├──────────────┬──────────────────────────────────────┬─────────────────────────────┤
│ 左栏 280      │ 中栏 diff                             │ 右栏 300                     │
│ 变更分组      │ 文件头：路径 状态 统一/并排 上/下一处   │ 提交框：信息、amend、提交     │
│  未暂存 7     │ ───────────────────────────────────   │ 本次提交摘要                  │
│   ✓ 文件行    │  旧行号 新行号  ± 高亮颜色             │ 最近提交（可点开 diff）        │
│  已暂存 5     │  hunk 头 + 行级操作                    │ 仓库状态：冲突/储藏/上游        │
│ 分支/历史     │                                       │                             │
├──────────────┴──────────────────────────────────────┴─────────────────────────────┤
│ main · ↑2 ↓1 · 12 变更 · 1 冲突 · git 2.42.0                                       │
└───────────────────────────────────────────────────────────────────────────────────┘
```

- 左栏是**上下文栏**：按顶部 tab 切换成变更树 / 历史列表 / 分支列表 / 储藏 / 标签，不堆五套并排面板。
- 中栏 diff 支持统一与并排两种；hunk 头可 stage/unstage 单块；图片（png/jpg/gif/webp/svg 等）按两侧版本取原始字节并排对比「修改前 / 修改后」，其它二进制与超大文件给"用系统应用打开"。
- 右栏常驻提交框与最近提交，保证"改完能立刻提交"，不用来回切 tab。
- 冲突与危险操作走独立模态层，不挤占主布局。

## 6. 分期与工作量

| 阶段             | 范围                                                                                                                                                                                        | 估时   | 验收                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------- |
| **P0**           | 仓库探测、status、文件级 stage/unstage/discard、diff（统一视图）、commit/amend、log 分页+详情、分支列表/切换、fetch/pull/push、**编辑器内联 blame 注解 + 悬停卡片**、错误回显、危险操作确认 | 4–5 天 | 日常「看变更→改→提交→推」全在面板完成；悬停任意行能看到是谁、哪次提交改的 |
| **P1**           | hunk 级 stage、并排 diff、拓扑图、文件历史、merge/rebase + 冲突工作台、stash、tag、reset/revert/restore、行内变更指示条、进度流、备份引用                                                   | 4–6 天 | 冲突可全程在面板解决；破坏性操作可恢复                                    |
| **P2**           | 交互式变基排序、cherry-pick、reflog 时间线、签名（GPG/SSH）、hooks 管理、多远程/凭据提示                                                                                                    | 4–5 天 | 与团队工作流对齐                                                          |
| **P3（另立项）** | submodule、worktree、LFS、sparse-checkout、filter-repo                                                                                                                                      | —      | —                                                                         |

依赖顺序：runner → repo/status → diff → commit → 面板 P0；P1 的冲突工作台依赖 merge.ts 的冲突态解析。

## 7. 验收标准

1. 50k 文件仓库：打开面板 1.5s 内出 status 首屏；滚动不掉帧；diff 按文件懒加载。打开文本文件后 blame 注解 1s 内出现，悬停卡片定位准确、不跟随滚动错位。
2. 所有写操作失败时都显示 `git` 原始错误，且 UI 状态回滚到操作前。
3. 冲突场景（merge / rebase / 二进制冲突）都有明确下一步，不会卡在中途。
4. 强推、硬重置、clean 三个动作必须二次确认，并能在面板里找到恢复入口。
5. 断网/凭据失效时提示可操作（"重试 / 配置 SSH / 检查 remote URL"），不是一句"网络错误"。

## 8. 风险与取舍

- **输出解析**：git 文本输出随版本变化。对策：只用 `-z` / `--format` 自定义分隔符 / `--porcelain=v2`；解析失败时降级显示原始输出并上报，不静默错乱。
- **交互式命令**：`git add -p`、`git rebase -i` 需要 TTY，一律不用；hunk 级操作走 `git apply --cached` 补丁、交互式变基走脚本化 `sequence editor`。
- **凭据**：不内嵌密码框；依赖 SSH agent 与系统 credential helper（macOS Keychain）。HTTPS + 2FA 走网页授权提示。
- **大仓库状态开销**：status 是最大成本项，默认 `--untracked-files=normal`，提供"忽略未跟踪"开关；轮询只在面板可见时进行。
- **不在首版做**：内置合并编辑器写入 index 的行级编辑（P2）、LFS 指针处理、子模块嵌套状态。

## 9. 落地文件清单（预估）

新增：

```
src/main/loop/git/{runner,repo,status,diff,log,branch,remote,commit,merge,stash,tag,blame,inline,guard}.ts
src/shared/git.ts                      # 类型 + IPC 通道常量
src/renderer/src/components/devedit/git/{GitPanel,GitStatusPanel,GitDiffView,GitCommitBox,GitHistoryView,GitBranchPanel,GitStashPanel,GitTagPanel,GitConflictView}.vue
src/renderer/src/components/devedit/git/blameExtension.ts   # CodeMirror 状态字段 + decoration + hoverTooltip
src/renderer/src/components/devedit/git/BlameCard.vue      # 悬停提交卡片
```

改动：

```
src/preload/index.ts / index.d.ts      # 暴露 window.api.git
src/main/loop/editor.ts（或新 index 注册处）  # registerGitIpc()
DevOverlay.vue                         # 新增 git 面板与右侧 rail 入口
tests/git.test.mjs                     # 解析器与护栏回归（临时仓库）
```
