> 本项目依托橙子ai平台而开发，软件并不负责agent推理，所有推理都在橙子ai服务端进行，本平台会存储您的数据以提高服务质量，这点你必须清楚。

# Every Buddy 是什么

- 一个基于agent包理念的agent平台工具
- 没有任何agent引擎
- 不支持任何单独使用tools、skills
- 他还只是一个孩子

## 单实例与开发版隔离

同一台电脑上，每个通道（开发版 / 正式版）全局只能运行一个实例：再次启动会退出并唤起已经打开的窗口。两个通道之间互不干扰，可以同时运行。

| 项目             | 正式版（打包后）                               | 开发版（`electron-vite dev` / `preview`） |
| ---------------- | ---------------------------------------------- | ----------------------------------------- |
| 应用名           | Every Buddy                                    | Every Buddy Dev                           |
| `userData`       | `应用数据目录/Every Buddy`（单实例锁也在这里） | `应用数据目录/Every Buddy Dev`            |
| 插件与配置       | `~/.every-buddy`                               | `~/.every-buddy-dev`                      |
| 项目根目录       | `~/EveryBuddy`                                 | `~/EveryBuddy-Dev`                        |
| Windows 应用编号 | `com.everycode.desktop`                        | `com.everycode.desktop.dev`               |

- 单实例锁跟着 `userData` 走，两个通道各锁各的，所以开发版和正式版可以同时打开；同一通道的第二个实例会被拒绝。
- 第一次以开发版启动时，会把旧开发版的数据（`应用数据目录/desktop` 里的登录态、界面偏好、工作目录记录）复制一份到新目录。旧的默认目录 `~/EveryBuddy` 会被丢掉，开发版回落到 `~/EveryBuddy-Dev`；迁移只发生一次，之后两边各管各的。
- 需要临时固定通道时，可以设置环境变量 `EVERYCODE_CHANNEL=dev|prod`。
- 本机数据根目录从 `~/.every-code` 改名为 `~/.every-buddy`：第一次启动时把旧目录复制过来，旧目录保留不删；开发版的旧目录是 `~/.every-code-dev`。
- `EVERYCODE_HOME` 仍然优先级最高，测试和自定义目录不受通道影响。
- 开发时默认 `npm run dev` **不 watch 主进程**，改了 `src/main` 代码后自己重启查看；重启会照常显示窗口，并沿用上次的窗口位置和最大化状态。
- 需要主进程热重启时用 `npm run dev:watch`。它会随 `src/main` 改动自动重启整个应用，窗口也会重新弹出——这是热重启的代价，按需使用。

## 项目目录

用户不用先选文件夹：在对话里说出第一条需求时，客户端会按这句话在本机项目根目录（`~/EveryBuddy`，开发版是 `~/EveryBuddy-Dev`）下自动建一个项目文件夹，并把这条会话绑上去。

- 项目根目录只是容器，本身不作为工作目录出现，也不会登记成空间下的目录；侧栏看到的是一个个项目。
- 文件夹名 = `时间戳-slug`，例如 `20261208-1520-zuo-yi-ge-fan-qie-zhong`：前半段是建目录的时间（年月日-时分），后半段是会话标题转成的拼音/英文，全小写、空格和标点统一成 `-`，太长按单词边界截断。同一分钟内重名会加 `-2`、`-3`；上一轮失败留下的同名空目录会被复用。磁盘上是英文，侧栏和标题栏仍显示用户原话。
- 建目录时顺手 `git init`；本机没装 git 就直接跳过，不报错也不阻塞发送，项目照常可用。
- 另建项目点侧栏顶部「新建对话」；在已有项目里继续点项目行右侧的「+」。
- 老版本把根目录当工作目录登记过：升级后侧栏不再显示这一项，本机缓存里的这条记录会在启动时自动清掉，里面的旧会话仍可在会话列表里打开。
- 项目行右侧「⋯」菜单：打开文件夹、编辑项目、移动到分组…（弹窗里点选目标分组）、移出项目。
- 分组行右侧「⋯」菜单：重命名分组、删除分组。删除只是让分组从侧栏消失（服务端归档），里面的项目会自动转到未分组，本机文件夹和会话都不受影响。
- 手动「新建项目 / 选择已有文件夹」的入口还在，给习惯自己管仓库的人用。
- 项目行的「⋯」里有「打开文件夹」，直接在 Finder / 资源管理器里定位到该项目。

## 停止生成

点「停止生成」后停的是服务端这一轮运行：已经写进磁盘的文件留在原处，没做的步骤不会自己继续。

- 服务端的停止接口会把这一轮整轮丢掉，被停的正文、工具记录都不会落库，所以客户端在本地补一条结算：「这一轮写入了 N 次文件 / 执行了 N 条命令」，说清哪些改动已经落地、哪些没有。
- 如果模型被打断得没来得及说话，这条结算还会跟着用户的下一条消息一起发给模型（只改发给服务端的正文，气泡里仍是用户原话），让它先看磁盘现状再继续，不要假设上一步已经完成。
- 换账号触发的 abort 不算用户主动停止，不会塞这条提示。

## 工作空间

左侧图标栏是「对话 / 任务 / 能力中心」，列表栏跟着当前分区切换；账号菜单和设置按钮固定在侧栏底部，设置以弹窗形式打开。打开应用直接进对话页，并回到上次停留的空间。

- 空间在上，目录在下：一个空间可以登记多个本机目录，并从中选一个作为当前目录。目录只是空间内部的分组，不是空间本身。
- 空间名称、描述和图标保存在服务端，并按「用户 + 客户端」隔离：同一账号在不同电脑上各有自己的空间列表，互不可见。客户端标识是本机生成的设备标识，保存于本机 localStorage（`everycode.clientId`）；开发版和正式版使用各自的 userData，因此空间也各自独立。图标存的是标识（`folder`、`code` 等），界面由 `WorkspaceIcon.vue` 统一渲染成线性 SVG；旧版本存的 emoji 会在读取时自动换算，不需要迁移数据。
- 每个空间有独立的编号。对话、任务按空间隔离，切换空间只看到本空间的数据；对话在空间内再按目录分组。不属于任何空间的目录归入「未分组」，同样有自己的对话和任务（服务端按 `workspaceId = 0` 记录，任务再按客户端过滤，避免串到同账号的其他电脑）。
- 空间与本机目录的对应关系只存在本机，不上传服务端；同一空间只在本机有效，换一台电脑不会看到这台电脑的空间。
- 旧版本按单个目录保存的数据会迁移成该空间下的一个目录，不会为每个目录新建空间。
- 旧版本按目录保存的对话和本地任务：服务端的旧对话在登录后会按目录归属到空间，多个历史目录都并入同一个空间，服务端按用户和客户端保证不重复导入、不覆盖已归属的数据；旧版本本机 `schedules.json` 里的定时任务不会自动上传，需要在对应空间的任务页点「导入旧任务」确认。导入只读取原文件、不修改或删除，只导入执行目录属于当前空间已登记目录的条目，且默认设为暂停；旧文件里的历史运行记录仍留在本机原文件，不会上传到服务端。
- 服务端工作空间表新增 `client_id` 并按 `(user_id, client_id)` 建索引。没有绑定客户端的旧空间记录不会再出现在任何客户端的列表里；升级前请确认没有需要保留的旧空间，或先手工补齐 `client_id`。

服务端需要同步使用本次的 `chengzi-agent-server` 代码，并开启 AutoMigrate，或手动部署新增的 workspace 相关表和列。桌面端启动时不会自动重启或部署服务端，请先升级服务端再使用工作空间功能。

## 工具

软件自带一组内置工具（read / write / edit / rm / find / grep / webfetch / shell_exec / shell_session_list / write_stdin / bash_output / kill_shell），用 TypeScript 写在 `src/main/loop/tool/builtin/`：`tools/*.ts` 只声明工具名、描述和参数，实现放在 `lib/`，随主进程一起编译进 `out/main`，不占资源目录、也不在运行期读脚本。客户端不再携带内置智能体包：提示词和技能正文都由服务端提供，客户端只执行工具调用。用户仍可以把 `.js` 直接放进 `~/.every-buddy/tools/`。

## 自定义工具

工具只能用 `.js`，一个文件定义一个工具，格式固定为 CommonJS：

```js
module.exports = {
  name: 'echo',
  version: '1.0.0',
  description: '回显文本',
  parameters: [{ name: 'text', type: 'string', description: '要回显的内容', required: true }],
  async run(args, ctx) {
    return String(args.text ?? '')
  }
}
```

- `name` 以小写字母开头，只含小写字母、数字和下划线。
- `version` 可选，工具定义版本，缺省 `1.0.0`；只支持 `1` / `1.0` / `1.0.0` 这类纯数字点分写法。改了参数或语义就升版本：服务端按 name + 版本匹配本机实现，版本对不上时工具调用直接报错，不会静默跑旧实现。
- `parameters[].type` 只能是 `string`、`number`、`integer`、`boolean`。
- `run` 返回字符串，超时 150 秒。`ctx.workspace` 是当前工作目录，`ctx.env` 是本插件的配置值，`ctx.agentId` 是本次调用的智能体编号，`ctx.packageDir` 是插件目录。
- 可以 `require` Node 内置模块。不要依赖额外的 npm 包。
- 文件直接放在 `~/.every-buddy/tools/`。子目录、`.ts` 和其他后缀不会加载。
- 配置值只能用 `ctx.env`（或运行期注入的同名环境变量）取。工具不负责读配置文件：不要去找它、也不要按目录拼路径猜它。

插件包里的 `tools/*.js` 使用同一格式，安装后和用户目录里的工具一起注册。内置工具先加载，用户和插件都不能用同名文件把 `read`、`shell_exec` 这类内置工具换掉。

## 工具库与技能库

「智能体」页侧栏新增「工具库」「技能库」两个分区，登录后直接维护服务端上当前账号自己的库条目（`/api/library/*`），与 Web 控制台能力对齐：

- 工具：新建 / 编辑 / 删除自建工具，协议支持客户端执行（websocket，由在线客户端的同名工具本地跑）与 HTTP 调用（服务端 POST 到指定 URL）；参数编辑支持嵌套子字段、枚举与默认值，校验规则与服务端一致。插件包带来的工具只读，改动请修改插件后重新注册；服务端预定义与管理员全局条目不在这个视角展示。
- 技能：新建客户端技能（本机目录，可用系统对话框选择）与 HTTP 技能；导入 zip 或整个技能目录生成服务端技能；详情页提供文件面板（新建 / 编辑 / 上传 / 删除，SKILL.md 为入口不可删），支持 Markdown 预览与 front matter 展示；可下载技能 zip。
- 删除会提示被多少个智能体引用；智能体与库条目的绑定关系仍在服务端控制台维护。
- 需要服务端已部署 `/api/library/*` 相关路由（`chengzi-agent-server` 的 `routes_custom.go`），旧服务端会提示加载失败。

## 智能体插件

顶栏「智能体」页可以安装 `.cpk` 或 `.agent`。两者都是 zip，清单与 chengzi 的 `.cpk` 相同，并可以带上 `tools/*.js` 和自定义配置界面：

```
manifest.yaml
prompt.md
skills/<name>/SKILL.md
tools/<name>.js
ui/index.html          # 可选：配置界面入口
ui/…                   # 可选：界面用到的 css / js / 图片 / 字体
```

安装到 `~/.every-buddy/packages/`。登录后会把提示词、技能和工具同步到服务器。技能和工具都走 websocket，由这台电脑读取技能目录并执行 `.js` 工具。

已安装的包可以再导出去：能力中心每张插件卡片的「打包输出」会把安装目录重新打成 `<id>-<version>.cpk`，
默认写到系统下载目录（可另选），导出前按安装规则（`package/verify.ts`）再校验一遍，配置值不在包内。

### 内置工具

内置工具对应后台的「全局工具库」：定义与说明由服务端统一维护，实现随客户端发布，所有智能体固定全量可用：

- 工具在 `src/main/loop/tool/builtin/tools/*.ts`，公共实现放在同级的 `lib/`，与主进程一起编译进 `out/main`，启动即注册，不读磁盘、不 `require` 外部文件。
- 内置工具不占用户安装目录，也不能被安装包或用户工具覆盖；插件清单不再声明 `predefinedTools`（老包里的字段会被忽略），智能体配置页只读展示、不提供勾选，智能体目录里也不记录这份名单。
- 每个内置工具带一个 `version`（单版本字段，不做语义比较）。上报清单时随 name 一起报给服务端，服务端调用帧里带 `toolVersion`；本机没有同版本实现就拒绝执行。
- 客户端不携带内置智能体：提示词、技能清单和技能正文都由服务端（`chengzi-agent-server/internal/builtinagent`）提供。没有选择智能体时，聊天默认使用服务端的内置编程助手。
- `eb_agent_` 前缀和旧版本同步出去的 `coding-agent` 都保留给内置智能体，用户不能创建同标识的智能体；服务器上已经存在的同名旧记录会在列表里隐藏。
- 本机索引里旧的内置包记录不再合并展示；同名旧安装目录保留但不参与加载。

### 配置界面

清单里不再声明 `env`，宿主也不认识插件的配置项。要不要配置、配哪些项、怎么校验、怎么提示，全部由包里的 `ui/index.html` 决定：

- 包内有 `ui/index.html` 才显示「配置」入口，没有就不显示。
- 点「配置」弹出宿主窗口，里面是沙箱 iframe（无 Node、无宿主 DOM），只加载该包 `ui/` 目录。
- 页面用相对路径引用自己的资源，地址形如 `ecpkg://ui/<插件 id>/index.html`。
- 只允许 html/css/js/json/图片/字体等静态文件，`ui/` 合计不超过 8MB。

宿主会在页面头部注入 `window.ecpkg`：

```js
await ecpkg.info()           // { id, name, version, theme }
await ecpkg.getEnv()         // { OPENAI_KEY: '...' }，只有本插件保存过的值
await ecpkg.setEnv({ ... })  // 合并保存，键名需是合法环境变量名
await ecpkg.clearEnv()       // 清空本机配置
ecpkg.notify('已保存')        // 宿主里弹一条提示
ecpkg.close()                // 关闭弹窗
ecpkg.theme()                // 'light' | 'dark'，另有 onTheme(fn)
ecpkg.onSave(fn)             // 用户点宿主的「保存」时回调 fn
```

宿主的弹窗底部有「保存」按钮，点击后不会自己去读字段，而是给插件界面发一条 `save` 消息。插件用 `ecpkg.onSave(fn)` 注册回调，在回调里收集自己的表单、校验后调用 `ecpkg.setEnv(...)` 写入；保存成功与否、怎么提示，也由插件决定。

注入的样式变量（`--ec-canvas`、`--ec-fg`、`--ec-border`、`--ec-accent`、`--ec-field` 等）跟随宿主主题，界面直接用就能和宿主一致。

### 配置值放在哪

- 值存 `~/.every-buddy/env/<插件 id>.json`，权限 600，**不在插件目录里**。
- 工具只能通过 `ctx.env` / 同名环境变量取自己那份，不同插件的值互不可见。
- 工具结果回给上游之前，已保存的值会被替换成 `***`。

## 内嵌浏览器（agent-browser / CDP）

右侧详情面板的浏览器标签是真正的 `WebContentsView`。应用会在启动时打开本机回环 CDP（端口 0，系统分配），并把端口与标签映射写到 `<数据根>/browser-cdp.json`：

- 环境变量 `AGENT_BROWSER_CDP` / `AGENT_BROWSER_SESSION` 已指向应用内浏览器，AI 的 shell 里直接 `agent-browser snapshot -i` 就会连上来，不会再另起 Chrome。
- agent-browser 已随安装包内置（版本跟随 `package.json`，用户机器无需全局安装），运行时优先用 `<resources>/agent-browser/`；只有内置缺失才回退到系统全局的那份。
- agent-browser 默认落到第一个 page target（应用主界面），驱动网页前必须先切到状态文件里的 `active.targetId`：`agent-browser tab $EVERYCODE_BROWSER_TARGET`（`EVERYCODE_BROWSER_TARGET` 由主进程随激活标签更新）。
- 没切标签就直接 `agent-browser open <url>` 时，主窗口和独立面板窗口都会被导航出去。现在两个窗口都装了导航闸门：外部 http(s) 导航一律拦下，改在详情面板里开标签（停靠态、独立窗口都支持），聊天界面原地不动；应用自己的地址（Vite 服务 / `file:`）照常放行。
- 页面里的 `target=_blank` / `window.open` 不再交给系统浏览器，改在面板内开新标签；普通链接照常在当前标签内下钻。
- 需要关掉 CDP：`EVERYCODE_DISABLE_BROWSER_CDP=1`；要固定端口：`EVERYCODE_BROWSER_CDP_PORT=9333`。

细节与限制见 `docs/browser-cdp.md`。

## 窗口拖拽区与浮层（约定）

- `window-drag` 是 Electron 的窗口拖拽区：落在其中的鼠标事件**优先归系统拖窗口**，区内的按钮/输入框还要单独 no-drag 才可点。
- **全屏浮层、弹窗、抽屉的根节点，只要可能盖到拖拽区，必须加 `window-no-drag` 工具类**（`-webkit-app-region: no-drag`）。否则界面渲染正常、按钮位置正常，但整层点不动——`UiDialog` 与开发浮窗都按这条处理。
- 新增遮罩层直接用 `window-no-drag`，不要各自写 scoped 样式；开发版启动后会自动巡视新增的全屏 `fixed` 节点，缺少该类的会在控制台打 `[drag-region]` 警告。
- 不要把 `window-drag` 铺在大块可交互区域上：拖窗口交给顶部导航条或细条（参考 `ScheduleView` 顶部 `h-1` 拖拽条），交互越多的地方越不该标 drag。

## 打包

安装包都由 `electron-builder` 输出到 `dist/`，配置在 `electron-builder.yml`。

| 命令                   | 产物                                                   |
| ---------------------- | ------------------------------------------------------ |
| `npm run build:all`    | macOS（dmg，arm64）与 Windows（nsis setup，x64）一次出 |
| `npm run build:mac`    | 只出 macOS                                             |
| `npm run build:win`    | 只出 Windows                                           |
| `npm run build:unpack` | 只解包成 `dist/<platform>-unpacked`，不压缩成安装包    |
| `npm run clean`        | 手动清空 `dist/`                                       |

- 每个打包命令都是「编译 → 清空 `dist/` → 打包」。清空放在编译之后：编译失败时上一次的产物还在，不会白清；真正开始打包时目录已经空了，`dist/` 里只有本次产物。
- 不清理会越积越乱：上一版的 dmg / exe 和这一版混在同一个 `dist/` 里，上传 artifact 或发给别人时容易拿错。
- 在 macOS 上可以直接交叉打 Windows 包（nsis），不需要 wine，也不用另开 Windows 机器；CI 仍按平台分矩阵跑（见 `.github/workflows/release.yml`）。
- Linux 目标（deb）只在 Linux 上打：`npm run build:linux`。
- 不提供免安装包：macOS 只出 dmg（arm64，不再单独打 Intel 版），Linux 只出 deb，Windows 只有 nsis 安装包。
