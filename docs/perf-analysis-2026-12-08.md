# AI 执行链路性能分析（内置浏览器 / 内置终端 / 内置工具）

2026-12-08 · Every Buddy Dev 1.3.5 · macOS arm64（Apple Silicon）· Electron 开发版正在运行

## 结论先说

三条链路的**单步开销都不高**，真正的性能问题集中在四类：

1. **冷启动和一次性成本**：应用启动后第一条 `shell_exec` 约 0.86–0.96s（探测登录 shell 的 PATH，实测 780–820ms）；第一条浏览器命令 3.1s（agent-browser 新会话初始化）。
2. **等待型耗时**：后台页面的普通截图要卡满 **30.0s** 才报错；`shell_exec` 默认前台超时 **120s**，dev server 这类命令会白等 2 分钟。
3. **资源不回收**：本机已累积 **6 个**本项目内置的 agent-browser 守护进程（PPID=1，共 31MB，最早昨天 16:28）；终端输出落盘目录 24 小时内已堆到 **246MB**。
4. **单点内存尖峰**：`read` 读 30MB 文件峰值 **+90MB**；`bash_output` 带 filter 查 20MB 落盘 **+136MB**（全量读出再按行拆分），更大的日志会直接卡住主进程。
5. **整体内存**：开发版 3 个页面 468MB 足迹；每个内置浏览器标签 69–139MB，8 个上限理论 1.1GB；后台任务每个 2.3MB 保留 30 分钟且无法提前释放。

工具分发本身不是瓶颈：`inspectJsTools()` 0.02ms、`findJsTool('read')` 0.02ms、读 3KB 文件的 `runTool` 0.06ms。

> 测量说明：本机 load average 约 9（Cursor / Chrome / 豆包同时在跑），同一命令在不同时段有 2–4 倍抖动，下文给的是中位数与区间。所有脚本在 `tests/perf/`，可复跑。

## 测试方法

三个基准直接调用编译后的真实实现（只把 electron 的 `app` 换成极简替身），不是另写一份逻辑：

- `tests/perf/shell-bench.js`：pty 起命令、大输出吞吐、后台任务高输出，并用 4ms 心跳测主线程最大停顿。
- `tests/perf/tool-bench.js`：工具分发、`read` 大文件耗时与堆增长、grep/find 扫描成本。
- `tests/perf/browser-bench.js`：连正在运行的应用 CDP 端口（从 `~/.every-buddy-dev/browser-cdp.json` 取），只做只读命令。
- `tests/perf/memory-bench.js`：用 `--expose-gc` 跑，测前台大输出、6 个后台任务、filter 大文件、终端缓冲区的堆与回收。
- `tests/perf/page-heap.js`：通过 CDP `Runtime.getHeapUsage` 读每个页面自己的 JS 堆，不碰页面内容。

复跑：`node tests/perf/run.js [cdpPort] [session]`。

## 一、内置浏览器

### 实测

| 场景                                        | 耗时                            |
| ------------------------------------------- | ------------------------------- |
| 单条 `get url` / `get title` / `eval`（热） | 7–8ms                           |
| `tab list`                                  | 6ms                             |
| `snapshot`（必应首页）                      | 52–92ms，输出 24.5KB            |
| **新会话首条命令（冷）**                    | **3168–3181ms**                 |
| 同会话第二条                                | 11–14ms                         |
| Code Mode 20 步 `get url`                   | 136–163ms                       |
| Code Mode 5 次 `snapshot`                   | 398–541ms                       |
| **普通截图（页面在后台）**                  | **30010ms，失败 `os error 35`** |
| 整页截图（同一状态）                        | 440–1338ms                      |

常驻 daemon 在时，CLI 单次进程启动只有 19ms、端到端 7–8ms，所以「每条命令 spawn 一次 CLI」这个设计在热路径上不是问题。

### 问题

**1. 新会话首条命令 3.1s**

`agent-browser` 的会话状态是冷启动时建立的。应用固定用 `everycode-browser` 会话，所以每个应用进程只付一次；但这个成本正好落在用户第一次让 AI 操作网页上。而且任何导致 daemon 重启的动作（端口变化、手动清理、异常退出）都会让这 3s 再出现一次。

**2. 守护进程不回收**

```
ps -eo pid,rss,lstart,command | grep "every-code/node_modules/agent-browser"
```

本机现况：6 个项目内置 daemon 残留，共 31MB，PPID 全是 1，最早一个是昨天 16:28。`agent-browser` 每个会话名一个 daemon，应用退出时没有清理逻辑，`src/main/browser/cdp.ts:120` 的 `bindAgentBrowserTab` 和 codemode 首次绑定都会拉起它。长期跑下去会稳定累积（全部 agent-browser 进程已有 21 个）。

**3. 后台页面的普通截图卡 30s**

CLI 在页面不可合成时，普通截图会等 30s 后返回 `os error 35`；整页截图在同一状态 0.4–1.3s 成功。`src/main/loop/tool/builtin/lib/agentBrowser/codemode.ts:219-254` 有兜底（先读 `document.visibilityState`，hidden 就改 `--full`；失败再重试一次），但它有盲区：

- 参数里带 `--selector` 时，`fullShotArgs`（`:451`）直接原样返回，不会补 `--full`；
- 文档 `visibilityState` 是 `visible`、但视口是 0×0（面板折叠、视图没挂上）时，判定不成立；
- `MAX_STEP_MS = 45_000`（`:14`）意味着一次失败最坏占掉 45s 预算。

**4. 切标签触发重绑 + MCP 重连**

`src/main/browser/index.ts:223-233`：每次激活标签变化，spawn 一次 `agent-browser ... tab <targetId>`，并在 400ms 后调用 `reconnectAgentBrowserConnectors()`；`src/main/loop/mcp/manager.ts:217-230` 会把**每个**含 `agent-browser` 的连接器 close 掉再重连。本机两个连接器都是 `enabled: false`，所以现在没有代价；一旦启用（尤其 `npx chrome-devtools-mcp` 那类），每次点标签都是秒级进程重启，期间 MCP 工具不可用。

**5. snapshot 体积**

单次 24.5KB。一段脚本里拍 5 次就是 120KB 上下文（约 3 万 token），而 `MAX_STEPS` 是 60。性能上是几十毫秒，成本上是上下文和模型侧解析。

## 二、内置终端（shell_exec / pty）

### 实测

| 场景                              | 耗时                  |
| --------------------------------- | --------------------- |
| `echo hi` 首次（含 PATH 探测）    | p90 **859–963ms**     |
| `echo hi` / `true` / `pwd`（热）  | 8–45ms                |
| `node -p 1+1`                     | 31–72ms               |
| `git status --short`              | 29–68ms（7.2KB 输出） |
| `npm --version`                   | 68–153ms              |
| `seq 1 100000`（0.6MB）           | 30–137ms              |
| `seq 1 500000`（3.3MB）           | 84–563ms              |
| `seq 1 2000000`（13MB）           | 407–1835ms            |
| 后台任务启动（PATH 已预热）       | 164–240ms             |
| 后台 2.4MB 输出期间主线程最大停顿 | 5.7–13.1ms            |

pty + 登录 shell 本身很轻（`zsh -lc echo hi` 裸测 27–33ms），大输出也没让主线程长时间卡死——同步落盘和 ANSI 正则都是按帧做的，单帧成本很小。

### 问题

**1. 首次 0.86–0.96s 的 PATH 探测**

`src/main/loop/mcp/env.ts:114` 的 `systemPath()` 用 `zsh -ilc 'printf %s "$PATH"'` 拿用户终端 PATH，实测 **780–820ms**（本机 .zshrc 里有 nvm 等初始化）。结果进程内缓存，但缓存是懒加载的，于是 AI 的第一条命令替整个应用付这笔钱。

**2. 默认 120s 前台超时**

`src/main/loop/tool/builtin/lib/shell.ts:38`。命令在前台等满 120s 才转后台（转后台本身只要 250ms）。模型如果漏写 `run_in_background`，一次 `npm run dev` 就是 2 分钟空转。

**3. 输出落盘占磁盘**

单任务落盘上限 200MB（`:48`），保留 30 分钟；前台任务的文件交给系统临时目录 TTL。当前 `<临时目录>/everycode-shell-output` 已有 **246MB / 94 个文件**（24 小时内）。并行 6 个后台任务最坏可写 1.2GB。

**4. 用户终端的 replay 偏大**

`src/main/terminal/index.ts:178-183` 保留 `200_000 × 4 = 80 万`字符，attach 时一次性 `term.write()` 给 xterm。切回/重开面板时这是一次同步解析 80 万字符（含转义序列），有可见卡顿风险。

**5. 40KB 内联上限**

`MAX_INLINE_CHARS = 40_000`（`:58`）。看 13MB 的构建日志，模型只能拿到首尾 40KB + 落盘路径，后续要 read/grep 续看，多几次往返——这是设计取舍，但对「让 AI 自己看日志」的场景偏小。

## 三、内置工具

### 实测

| 场景                               | 耗时 / 开销              |
| ---------------------------------- | ------------------------ |
| `inspectJsTools()`                 | 0.02ms                   |
| `findJsTool('read')`               | 0.02ms                   |
| `findJsTool(名字不存在→扫全部包)`  | 1.2–1.3ms                |
| `runTool('read' 3KB)`              | 0.05–0.06ms              |
| `read` 30MB（默认）                | 48–72ms，**堆 +83~85MB** |
| `read` 30MB（limit=50）            | 13–26ms，堆 +42MB        |
| `grep` 全仓无命中（读遍所有文件）  | 34–47ms                  |
| `grep node_modules` 命中上限       | 65–76ms                  |
| `find node_modules`（上限 1000）   | 28ms                     |
| 结果脱敏（40KB，8 个密钥）         | 0.04ms                   |
| 进程面板 `ps` 快照（两次同步调用） | 86ms 阻塞                |

### 问题

**1. `read` 全量读入再拆行（最该改的一条）**

`src/main/loop/tool/builtin/lib/read.ts:12-13`：`readFileSync` + `split('\n')`，之后才按 `limit` 截。30MB 文件 → 85MB 堆；`limit=50` 也照样 +42MB。几百 MB 的日志会直接让主进程停顿或 OOM，而 `read` 正是 AI 看构建日志最常用的工具。

**2. 工具跑在主进程**

`read` / `write` / `edit` 都是同步 fs，大文件会阻塞 UI（窗口、IPC、终端刷新都在同一个线程）。`grep` / `find` 已经用 `fs.promises` 读盘（47ms/76ms 可接受），说明异步路线是可行的。

**3. 分发不是瓶颈**

`resolveToolForFrame` 每帧走一次 `inspectJsTools()`（`src/main/loop/tool/jsTool.ts:71`），会 `readdirSync` + 每个工具文件一次 `statSync`。当前 12 个内置 + 0 个用户工具，0.02ms。只有本机放几十个自定义工具时才会到毫秒级，属于低优先级优化。

**4. 进程面板打开时顿一下**

`psSnapshot()` 两次 `execFileSync`（`shell.ts:1106`、`:1142`）共 86ms 且同步。只在打开面板时发生，影响有限。

## 四、内存占用

### 整体（开发版，已运行 46 分钟，3 个页面：主窗口 + 2 个必应标签）

| 进程                   | RSS           | phys_footprint     |
| ---------------------- | ------------- | ------------------ |
| 主进程                 | 89MB          | 99MB（峰值 123MB） |
| 渲染进程（3 个之一）   | 86MB          | 139MB              |
| 渲染进程（主窗口）     | 39MB          | 87MB               |
| 渲染进程（另一个标签） | 80MB          | 69MB               |
| GPU 进程               | 45MB          | 63MB               |
| Network Service        | 38MB          | 11MB               |
| **合计**               | **372–410MB** | **468MB**          |

页面级 JS 堆（通过 CDP `Runtime.getHeapUsage` 读的）：

| 页面               | JS 堆           | DOM 节点 |
| ------------------ | --------------- | -------- |
| 主窗口（聊天界面） | 11.1MB / 12.4MB | 885      |
| 必应标签 A         | 31.3MB / 33.2MB | 513      |
| 必应标签 B         | 22.6MB / 24.4MB | 515      |

空闲 45 秒采样：主进程 footprint 稳定在 99MB，全进程 RSS 372MB → 382MB（GPU 与页缓存波动），没有单调增长。

另外，本机还跑着一个**正式版**（`/Applications/Every Buddy.app`，已连续运行 3 天 21 小时）：主进程 footprint **240MB**（峰值 295MB，RSS 只有 49MB，大部分被压缩/换出），渲染进程 152MB、GPU 126MB。比开发版主进程高一倍多，版本不同不能直接对比，但值得做长跑观察。

### 受控测量（同一份编译后的实现，先 GC 再采样）

| 场景                              | 堆变化                                         |
| --------------------------------- | ---------------------------------------------- |
| 基线                              | 14.1MB 堆 / 74MB RSS                           |
| 前台跑 13MB 输出                  | 堆 +1.2–2.8MB；**RSS 涨到 214–224MB 且不回落** |
| 6 个后台任务（各 1.9MB 输出）     | **+13.6MB（2.3MB/个）**，保留 30 分钟          |
| `kill_shell` 掉这 6 个已完成任务  | **−0.1MB（没有释放）**                         |
| `bash_output` filter 查 20MB 落盘 | **峰值 +136MB**，回落后 +1.9MB                 |
| `read` 30MB 文件                  | **峰值 +90MB**，回落后 0                       |
| 6 个用户终端会话（各 80 万字符）  | +4.6MB                                         |
| 内置浏览器每个标签                | 69–139MB 物理内存                              |
| 残留 agent-browser daemon（6 个） | 31MB                                           |

### 问题

**1. 过滤/读取大输出会在主进程造成 90–136MB 的瞬时峰值**

`readSpoolText`（`shell.ts:1030`）把不超过 32MB 的落盘文件整个 `readFileSync` 进来，过滤时再 `split('\n')` 成几百万个行字符串。20MB 文件实测峰值 **+136MB**——虽然几秒后回落，但峰值正好压在用户正在交互的主进程上，低内存机器会直接卡住甚至被系统杀掉。

**2. 每个内置浏览器标签 70–140MB，8 个上限 ≈ 1.1GB**

`BROWSER_MAX_TABS = 8`（`src/shared/browser.ts:70`），没有空闲标签回收或冻结策略。两个必应页就吃掉约 200MB；开满 8 个标签再叠加主窗口和 GPU，很容易到 1GB 以上。

**3. 后台任务每人 2.3MB，保留 30 分钟，且 `kill_shell` 释放不了已完成的**

已结束的任务调 `kill_shell` 只会回一句「任务已经结束」，`backgroundShells` 里仍持有会话（`shell.ts:411-419`），要等 30 分钟过期定时器（`BACKGROUND_CLEANUP_MS = 60s` 轮询）才释放。AI 连续跑几十条命令时，这部分会攒到几十 MB。

**4. V8 高位不归还系统**

13MB 输出让进程 RSS 到 224MB，堆里只留 1–3MB。这是 V8 与 pty 的常态，不是泄漏，但会让「刚让 AI 跑了个大命令」的应用看起来突然吃内存。配合多个标签时体感明显。

**5. 落盘文件是磁盘占用，不是内存**

`BACKGROUND_SPOOL_MAX_BYTES = 200MB` × 6 个并发任务，24 小时保留、最多 500 份；当前目录已有 246MB。

## 五、修复优先级

**P0（体感最明显）**

1. `read` 改成分块/按需读取：先 `stat`，按 `offset` 定位 + 只读目标行区间；超过阈值（如 50MB）直接拒绝并提示用 `shell_exec tail/sed`。文件：`src/main/loop/tool/builtin/lib/read.ts:12`。
2. 应用退出清理 agent-browser daemon，并让它只保留一个固定会话；同时启动后预热一次。文件：`src/main/browser/cdp.ts:120`、`src/main/index.ts` 的 `before-quit`。
3. 浏览器命令绕开 CLI 冷启动：codemode 直接用 CDP WebSocket（单条 ~1ms），能同时省掉 3.1s 冷启动和每步 7ms 进程启动。文件：`lib/agentBrowser/exec.ts`。
4. 截图策略收口：默认 `--full`（或先读 `innerWidth/Height`，为 0 直接走整页），`MAX_STEP_MS` 45s → 10–15s。文件：`codemode.ts:14`、`:219`、`:451`。

**P1（等待与资源）**

5. `systemPath()` 在 app ready 后预热，并把结果按 shell mtime 缓存到数据根。文件：`src/main/loop/mcp/env.ts:114`。
6. `shell_exec` 默认前台超时 120s → 30–60s，或识别 dev server 类命令直接后台化。文件：`shell.ts:38`。
7. 终端 replay 上限 80 万 → 20 万字符，且分批 `write`；主进程 buffer 同步降到 40 万。文件：`src/main/terminal/index.ts:178`。
8. MCP 重连只在「确实有 agent-browser 连接器 + 绑定真的变了」时执行，并跳过正在调用中的连接。文件：`src/main/browser/index.ts:223`、`loop/mcp/manager.ts:217`。

**P1（内存）**

9. `readSpoolText` 与 filter 改成流式逐行扫描（读 Buffer 按行切，不整体 `split`），并把 32MB 档位降到 8MB。文件：`shell.ts:1030`、filter 分支。
10. 后台任务完成后保留期 30min → 10min；`kill_shell` 对已完成任务也释放会话缓冲；或把内存窗口从 20 万字符降到 10 万。文件：`shell.ts:41`、`:411`。
11. 给浏览器标签加空闲回收：后台标签 `setBackgroundThrottling`，超过 N 个不活跃标签或总内存阈值时关闭最久未用的。文件：`src/main/browser/index.ts:370`。

**P2（长期）**

12. 单任务落盘上限 200MB → 20–50MB，保留 30min → 10min，退出时清空落盘目录（`shell.ts:48`、`:566`）。
13. 把一个工具的执行搬进 `utilityProcess`，主进程只做转发；至少 `read`/`write` 先异步化。
14. `ps` 快照改异步 `execFile`（`shell.ts:1106`）。
15. `inspectJsTools` 加 1s 缓存，减少每帧全量 stat（`jsTool.ts:71`）。
16. 主进程加内存看门狗：每 10 分钟把 `process.memoryUsage()` 写进日志，方便定位长跑累积（正式版主进程 footprint 已达 240MB）。

## 附：没有被验证为问题的部分

- 工具结果脱敏：SDK + 本机两层，40KB 文本 0.04ms。
- 聊天 Markdown 渲染：有 LRU 缓存，流式超过 16000 字符降级为 `<pre>`。
- 浏览器视口同步：ResizeObserver + rAF 节流，且与上次状态比较后才发 IPC。
- 终端 → 渲染层 IPC：16ms 批量，密集输出时 IPC 次数已降一个量级。
- 后台终端输出对主线程的影响：2.4MB 输出期间最大停顿 13ms，可接受。
