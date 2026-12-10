# 内嵌浏览器与 CDP

右侧详情面板的浏览器页签不是 iframe，而是主进程里的 `WebContentsView`。这样做能打开任意站点（不受 `X-Frame-Options` 限制），代价是它叠在渲染层之上，位置和显隐要由渲染层把占位 div 的矩形报给主进程。渲染层只负责地址栏、标签条和一块占位 div，网页本身始终跑在主进程创建的 view 里。

这份文档只讲两件事：**怎么让 AI（agent-browser）驱动用户当前看着的页面**，以及**页面里开新窗口的链接怎么处理**。

## 为什么用 CDP

agent-browser 是面向 Agent 的浏览器 CLI：`snapshot -i` 拿到带 `@eN` 引用的可访问性树，再 `click @e1` / `fill @e2 "text"`。它默认会自己起一个 headless Chrome；加上 `--cdp <port>` 之后，它连的是已有的浏览器。

应用内浏览器本身就是 Chromium，所以只要把 Electron 的 remote debugging 打开，agent-browser 就能直接驱动用户正在看的那个页面——用户能实时看到 AI 的点击、输入和跳转，登录态、Cookie、代理也都是面板里这一份。

## 内置 agent-browser

安装包自带 agent-browser 的原生二进制，用户机器上不装、装的是旧版本，都不影响使用；版本随应用发布，锁定在 `package.json` 的 `agent-browser` 依赖上。

构建时三步（`npm run build:mac` / `build:win` / `build:linux` 已串好）：

1. `npm install` 装下 npm 包，包里本身就带全平台二进制；
2. `scripts/prepare-agent-browser.mjs` 只把本平台的二进制复制到 `build/agent-browser/<平台>-<架构>/`，并补 `0755`（npm 镜像解包会丢执行位）；
3. `electron-builder.yml` 按平台 `extraResources` 到 `<resources>/agent-browser/agent-browser[.exe]`。

为什么不直接打进 asar：asar 不保留执行位，spawn 会 EACCES；而且 npm 包里是 7 个平台约 120MB，全塞进去只会白涨体积。所以 `files` 里排除了整个 `node_modules/agent-browser`，只把裁出来的单个二进制（约 16–18MB）放进 `Resources`。

运行时由 `src/main/browser/bin.ts` 定位，优先级：

1. `AGENT_BROWSER_BIN`：调试或临时换版本时手动指定；
2. 安装包内置：`<resources>/agent-browser/`；
3. 开发态 `node_modules/agent-browser/bin/agent-browser-<平台>-<架构>`：开发和安装包同版本；
4. 系统全局：老版本升级上来、内置缺失时的兜底。

内置目录会排到 `systemPath()` 的最前面，所以 AI shell 里直接写 `agent-browser ...` 命中的就是内置那份；服务端下发的 MCP 连接器如果 `command` 写的是 `agent-browser` 或某个全局绝对路径，连接时也会改写成内置路径。

平台覆盖：macOS arm64 / x64、Windows x64（ARM64 用 x64 走系统模拟）、Linux glibc x64 / arm64。musl（Alpine）不提供二进制。

升级 agent-browser：改 `package.json` 的版本号 → `npm install` → 重新打包，不要依赖用户机器上装了什么版本。

## 端口与状态文件

启动时（app ready 之前）主进程会加：

```
--remote-debugging-port=0
```

端口 0 表示由系统分配，Chromium 把实际端口写进 `<userData>/DevToolsActivePort`。主进程读出来后：

- 设 `AGENT_BROWSER_CDP=<port>`、`EVERYCODE_BROWSER_CDP_PORT=<port>`；
- 设 `AGENT_BROWSER_SESSION=everycode-browser`（命令里显式 `--session` 仍可覆盖）；
- 把端口、标签列表、当前激活页写到 `<数据根>/browser-cdp.json`（权限 600）。

`<数据根>` 开发版是 `~/.every-buddy-dev`，正式版是 `~/.every-buddy`；测试可用 `EVERYCODE_HOME` 覆盖。

状态文件长这样：

```json
{
  "port": 60692,
  "updatedAt": "2026-12-07T03:20:11.000Z",
  "session": "everycode-browser",
  "active": {
    "tabId": "f0f0…",
    "targetId": "D304D96E59FC698D80287D91ED3D1B89",
    "title": "Bing",
    "url": "https://www.bing.com/",
    "active": true
  },
  "tabs": [
    {
      "tabId": "f0f0…",
      "targetId": "D304…",
      "title": "Bing",
      "url": "https://www.bing.com/",
      "active": true
    }
  ]
}
```

- `targetId` 是主进程用 `webContents.debugger` 发 `Target.getTargetInfo` 对出来的，精确对应每个浏览器标签，不靠 URL/标题猜。
- `active` 由渲染层上报（当前面板里激活的标签），同一窗口只有一个。
- 标签增删、导航、标题变化、切换激活页都会节流刷新这个文件；应用退出时删除，避免工具连一个死端口。

## AI 怎么驱动当前页

环境变量已经铺好，所以命令可以直接写：

```bash
# 先切到用户当前看着的那一页（agent-browser 默认会落到应用主界面）
agent-browser tab "$EVERYCODE_BROWSER_TARGET"

# 然后照常 snapshot / click / fill
agent-browser snapshot -i
agent-browser click @e3
agent-browser fill @e5 "hello"
```

注意：

- **一定要先 `tab "$EVERYCODE_BROWSER_TARGET"`**。CDP 的 page target 里第一个是应用主界面（聊天窗口），不切的话 AI 会去点应用自己的按钮。
- 同一个 `AGENT_BROWSER_SESSION` 下，切过一次之后后续命令会停在这个标签，直到用户切了别的标签（`EVERYCODE_BROWSER_TARGET` 会变，需要重新切）。
- `agent-browser open <url>` 和 `tab new` 依赖 CDP 的 `Target.createTarget`，Electron 不支持，会报 `Not supported`。要让当前页跳转用：

  ```bash
  agent-browser eval "location.assign('https://example.com')"
  ```

  要在面板里开新标签，走应用自己的「＋」菜单（或页面里的 `target=_blank` 链接）；也可以由主进程暴露的 `browser:create` IPC 创建。

- `EVERYCODE_BROWSER_TARGET` 只表示某个标签的 targetId，不保证页面已经加载完；导航后先 `wait`/`snapshot` 再操作。

## AI 打开网页时落到详情面板

agent-browser 没有绑定标签时，`open` 会落到第一个 page target，也就是应用主界面。以前的结果是聊天窗口被整个导航走，详情面板里什么都没有。现在主窗口和独立面板窗口都装了导航闸门（`src/main/browser/shellGuard.ts`）：

- 跑出去的 http(s) 导航一律拦下，地址通过 `browser:open-in-panel` 广播给所有应用窗口；
- 停靠态由主窗口的 `DetailPanel` 开标签，独立窗口由弹窗自己的 `DetailPanel` 开标签；
- 已经开过同一个地址就直接切过去，不会重复开；
- 应用自己的地址（`ELECTRON_RENDERER_URL` 同源、`file:`）照常导航，刷新和 HMR 不受影响。

两段实现要注意：

- 渲染层发起的跳转（点链接、`location.href`）走 `will-navigate`，可 `preventDefault`；
- CDP 的 `Page.navigate` / `loadURL` 不触发 `will-navigate`、`will-frame-navigate`，只能在 `did-start-navigation` 里拦。**不能在事件回调里同步 `stop()`**：Electron 44 实测直接 SIGTRAP 崩主进程；挪到 `setImmediate` 里停即可，导航在提交前被掐掉，旧页面原地保留，不会出现 `chrome-error` 错误页。

## 开新窗口的链接

`setWindowOpenHandler` 不再 `shell.openExternal`。页面里的 `target=_blank`、`window.open`、`⌘` 点击等会：

1. 主进程校验并规范化地址（只放行 http/https）；
2. 通过 `browser:open-request` 把 `{ tabId, url, disposition }` 推给渲染层；
3. 渲染层展开详情面板，并按当前工作目录 `create` 一个新标签（复用 `BROWSER_MAX_TABS` 的淘汰策略）。

普通链接不经过 `setWindowOpenHandler`，仍然在当前 view 内下钻；`will-navigate` 继续拦截 `file:` / `javascript:` 等非 http(s) 协议。

## 开关

- `EVERYCODE_DISABLE_BROWSER_CDP=1`：完全不打开 CDP（不写状态文件，不设 agent-browser 环境变量）。
- `EVERYCODE_BROWSER_CDP_PORT=9333`：固定端口，方便手动 `agent-browser --cdp 9333` 调试。

## AI 驱动：内置 Code Mode 工具

内置浏览器不再挂 agent-browser MCP（29 个细粒度工具、schema 约 2.2 万 token），改成单个内置工具 `agent_browser_codemode`（定义约 230 token）：模型写一段 JS，脚本里 `await browser("命令", ...)` 一条条走，最后 `emit(结果)`，一次调用完成多步。

- 代码：`src/main/loop/tool/builtin/tools/agent_browser_codemode.ts` + `lib/agentBrowser/{exec,codemode}.ts`。
- 执行：每条命令 spawn 一次 `node_modules/.bin/agent-browser`（应用里有常驻 daemon，热调 40–80ms；冷启约 3s），参数白名单挡掉 `--cdp` / `--session` 等会改写浏览器身份的全局参数。
- 沙箱：`node:vm`，只有 `browser` / `emit` / `sleep` / `console`；没有 `require` / `process` / 动态 `import`，要读写文件交给其它工具（`shell_exec` 等）。同步执行 5s 上限防死循环，整段默认 60s。`emit` 可以调多次，结果按顺序全部回显（最多列最近 40 条），一组场景一次跑完不用攒汇总。
- 标签：`tab list|new <url>|close [序号|tabId]|<序号|tabId>` 走应用自己的通道，因为 Electron 的 CDP 不支持 `Target.createTarget` / `closeTarget`（CLI 会报 Not supported）。切换和关闭既认 `tab list` 里的 `index` 序号，也认 `tabId` / `targetId`。
- 后台页面：面板没显示这个标签时 `document.visibilityState` 是 `hidden`，真实鼠标事件会被丢掉（CLI 会等 5 秒再返回成功，点了等于没点）。此时 `click` / `check` / `uncheck` / `select` 自动降级成脚本触发，`@ref` 按「角色 + 可访问名」在 DOM 里反查。
- 截图：面板没显示这个标签时视口是 0×0，普通截图会卡满 30s 再报 `os error 35`；检测到页面在后台就自动改整页截图（`--full`），步骤里标注「页面在后台，视口为 0，自动改整页截图」。相对路径按本次调用的工作目录解析。
- 关闭 MCP：把 `<数据根>/mcp/agent-browser.json` 的 `enabled` 改成 `false`（或删掉该文件），重启应用。**关掉后服务端工具库里那 29 条 `mcp__agent_browser__*` 条目不会自动消失**（MCP 同步在连不上时故意不清空目录），它们仍占着旧智能体的绑定；新增内置工具要在服务端工具库登记同一条目（`protocol=websocket`、`folder` 留空，客户端按 name 找到本机实现），再绑到需要的智能体。

## 安全边界

CDP 只监听回环地址，但本机任意进程都能连上来读页面、执行脚本，权限和登录态相同。默认端口随机、状态文件 600，只是降低误连概率，不是隔离。只在可信机器上开启；不需要 AI 驱动时用上面的开关关掉。
