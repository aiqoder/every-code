# 编辑器增强：选中行送 AI、文件搜索、多格式预览、代码跳转

调研结论，不含实现代码。先读现状，再给每条能力的可选方案与取舍，最后是分期和风险。

---

## 1. 现状盘点（决定方案的前提）

| 事实 | 位置 | 对方案的影响 |
| --- | --- | --- |
| 编辑器是 CodeMirror 6，不是 Monaco | `components/devedit/CodeEditorPanel.vue` | 用 CM6 的 gutter / StateField / Decoration，没有 Monaco 的 Peek、DefinitionProvider 可直接用 |
| 文件读写只走三个 IPC：list-dir / read-file / write-file | `src/main/loop/editor.ts`、`src/preload/index.ts` | 新增搜索、预览、跳转都需要新 IPC，并沿用 `inside()` 的根目录守卫 |
| 文本读取上限 2MB，二进制靠「前 8KB 有 NUL 字节」判断 | 同上 | 预览不能复用这条链路：图片/视频/PDF 走字节流更合适 |
| 渲染进程 `webSecurity: false` | `src/main/index.ts` | `file://` 理论可用，但视频 seek、大文件、路径编码都更别扭，仍建议自定义协议 |
| 已有自定义协议范式：`ecpkg://` + `registerSchemesAsPrivileged` + `protocol.handle` | `src/main/loop/package/uiProtocol.ts` | 预览协议照抄这套结构，风险最低 |
| 对话请求体只有 `{content, agentId, clientId, toolResults}` | `src/renderer/src/api/chat.ts` | **没有附件/上下文通道**，选中行只能编译进 `content`，或推动服务端加字段 |
| 编辑器浮窗已有一条结构化通道 `add-context` | `DevOverlay.vue` → `ChatView.onDevAddContext` | 「加入对话」直接复用，按 block 合并、去重、限量 |
| 现有搜索能力：纯 Node 目录遍历 + 字节级匹配 | `src/main/loop/tool/builtin/lib/search.ts` | 同样不调用外部命令；编辑器侧需要结构化结果，不能直接返回工具用的字符串 |
| Markdown 渲染链路已完备（marked + highlight.js + DOMPurify） | `views/chat/components/markdown.ts` | Markdown 预览直接复用，只需补相对路径改写 |

结论：不需要引入 Monaco，也不需要大改架构。CM6 能覆盖需求，主要成本在**主进程新增索引/协议**和**渲染进程新增预览路由**。

---

## 2. 勾选行加入 AI 对话

### 2.1 三种交互方案

| 方案 | 体验 | 成本 | 风险 |
| --- | --- | --- | --- |
| A. 行号槽复选框（推荐） | 左侧 gutter 每行一个可点方框，Shift 连选，工具栏显示「已选 N 行」 | 中（一个 StateField + 一个 gutter + 一个标记类） | CM6 行号槽重绘要多写几行；滚动时 marker 复用需注意 |
| B. 只用文本选区 | 选中后点按钮/快捷键 | 低 | 大段选区不好核对，容易把无关行带进去 |
| C. 拖拽行到输入框 | 最像 Cursor | 高（跨组件 HTML5 DnD、浮动层拦截） | 浮窗 + 遮罩层下 DnD 事件容易丢 |

A 为主，B 作为补充入口（选中文本 → 「添加选中行」）。C 不做。

### 2.2 实现要点（CM6）

- 用一个 `StateField<RangeSet<GutterMarker>>` 存被选中的行，`StateEffect` 做 toggle / set-range / clear；`set.map(transaction.changes)` 保证编辑后行号跟着走。
- `gutter({ markers, domEventHandlers: { mousedown } })` 做点击与 Shift 连选；标记类的 `toDOM()` 返回一个空心方格，选中态换成实心，样式吃 `--ec-accent`。
- 切标签页时 StateField 随 `view.setState()` 重建，所以选中状态要按 tab 存在 Vue 侧（`Map<rel, ranges>`），切回时回灌。
- 取内容**必须用当前 doc 快照**，不能用磁盘文件：用户可能没保存。快照里标一行「含未保存修改」，让模型知道磁盘上是旧的。

### 2.3 送进对话的格式

对话请求体没有上下文字段，所以序列化成文本拼进 `content`。格式要同时满足人和模型：

```
@src/renderer/src/views/chat/ChatView.vue#L748-L760
```ts
...选中内容...
```
```

这样写的好处：
- `@path#L12-L20` 是 Cursor / Claude Code 的既有习惯，模型认得，也能让 agent 拿着 `dir + rel` 用自带的 `read` 工具回读最新内容（文件被改过时以磁盘为准）。
- 代码围栏带语言，模型不用猜。
- 片段本身在消息里，不依赖回读，断网/文件变动也不丢上下文。

配套约束：
- 单次上限建议 400 行 / 16k 字符，超出提示「取消部分选择」；输入框角标显示估算 token（约 字符数/3.5）。
- 同一文件的多段选择合并成一个块，块内用 `#L12-L20, #L34-L38` 标注。
- 发送后清空 context 列表，消息气泡里以折叠卡片显示引用来源（可点回编辑器对应行）。

### 2.4 数据流

```
CodeEditorPanel (gutter 选中)
  → emit('add-context', EditorContextBlock[])
  → DevOverlay 转发
  → ChatView.composerContexts（去重、合并、限流）
  → ChatComposer 顶部 chips（可删）
  → send() 时 compileContexts() 拼到 content 前面
```

`EditorContextBlock = { rel, ranges: [{from, to}], text, language, dirty }`，放 `src/shared/editor.ts`。

> 如果后续愿意动服务端：给 `ChatBody` 加 `contexts: [{path, startLine, endLine, content}]`，客户端不再拼字符串，服务端可做去重、裁剪、按模型预算压缩。这是更干净的形态，但**必须服务端同步上线**，否则桌面端老服务端会忽略字段（不影响兼容，只是白传）。

---

## 3. 文件搜索（文件名 + 内容）

### 3.1 文件名搜索（Quick Open）

主进程新增 `editor:search-files(root, query, limit)`，返回 `{ rel, name, dir, size }[]`。

索引构建三条路，按可用性降级（和现有工具探测思路一致）：

1. 纯 Node 递归遍历（`fs.readdir` 按目录广度优先，8 路并发），按 `IGNORED_DIRS` 跳过依赖/缓存目录。
2. 不调用 `rg` / `fd` 等本机命令：从桌面启动的客户端没有完整 PATH，跨平台也不保证有这些二进制，行为必须一致。
3. 递归遍历兜底：复用 `editor.ts` 里已有的 `IGNORED` 集合，加并发上限与总条目上限。

索引缓存：
- `Map<root, { entries, builtAt }>`，首次展开文件树时异步预热，TTL 30s 内直接命中；点刷新按钮强制重建。
- 大仓库（>5 万文件）只保留前 5 万条并标记 `truncated`，UI 提示「结果可能不全」，不做全量。
- 增量监听（chokidar）作为 P2：现在是懒加载树，监听整个仓库对 CPU 不友好，先不做。

排序打分（渲染进程做，纯函数、好测）：
- 分母：文件名完全相等 > 前缀 > basename 子序列命中 > 全路径子序列命中。
- 加分项：命中字符连续、命中位置在词边界（`/`、`-`、`_`、`.`、驼峰切换处）、匹配越靠后（文件名部分）权重越高。
- 减分项：路径深度、命中跨度。
- 典型的 VSCode 式 `fzf` 打分，30 行以内能写完，不需要引依赖。

UI：浮窗内 `⌘P / Ctrl+P` 打开命令面板，输入即搜，↑↓ 选择，Enter 打开（可预览），`⌘Enter` 在预览里打开。搜索输入框与面板复用现有 `UiTextarea` + Tailwind 变量风格。

### 3.2 内容搜索

新增 `editor:search-content(root, query, {ignoreCase, regex, glob})` → 结构化结果 `{ rel, line, col, length, preview }[]`，上限 200 条。

- 主进程逐文件扫描：固定字符串用 `Buffer.indexOf`（ASCII 大小写折叠在字节层做，偏移不变），正则模式才解码文本；8 路并发，单文件 4MB 上限，命中 200 条截断。
- UI 放编辑器左侧栏第二个 tab「搜索」：结果按文件分组，点击 → 打开文件、滚动到行、临时高亮（`Decoration.line` + 600ms 后淡出）。
- 文件内查找继续用 CM6 `basicSetup` 自带的搜索面板（⌘F），不重写。

---

## 4. 多格式预览

### 4.1 统一入口：`ecfile://` 协议

现在最别扭的地方是：图片/视频/PDF 都要走 IPC 读成 base64 再塞给渲染进程，2MB 上限、内存翻倍、视频不能 seek。

方案：仿 `ecpkg://` 新增一个只读文件协议。

- `registerSchemesAsPrivileged([{ scheme: 'ecfile', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])`，`stream: true` 是 `<video>/<audio>` 正常流式播放的前提。
- URL 形态建议 `ecfile://local/<rootToken>/<rel>`：
  - `rootToken` 是主进程在「当前工作目录确定」时生成的一次性随机 id（内存 `Map<token, rootAbs>`），**URL 里不出现绝对路径**，协议层只认 token，天然限制了可读范围，也免掉路径转义地狱。
  - 解析后仍走 `inside()` 的 resolve + realpath 双重校验，防符号链接逃逸。
- 响应要点：
  - Content-Type 用扩展名白名单（复用 `uiProtocol.ts` 里那张表并补 `mp4/webm/mp3/wav/pdf/md/avif/heic`）。
  - 支持 `Range` 请求返回 `206 + Content-Range`（用 `fs.createReadStream` 转 `ReadableStream`）。不处理 Range 的话，视频拖进度条会退回从头加载，大 PDF 也无法分段读。
  - 加 `x-content-type-options: nosniff`；不返回目录列表；不存在/越界一律 404。
- 备选：`net.fetch(pathToFileURL(abs))` 转发。更省代码，且能借用 Chromium 的 file handler（自带 Range）；但错误码不透明、越界校验依赖自己算 URL，所以推荐自己实现。

### 4.2 类型判定

主进程新增 `editor:stat(root, rel)`，返回 `{ kind, mime, size }`；`kind ∈ image | video | audio | pdf | markdown | text | binary | tooLarge`。

- **先按扩展名**，再看 NUL 字节。现在的判断把「前 8KB 有 NUL」当二进制，UTF-16 文本会被误判，扩展名优先能避免这类问题。
- `CodeEditorPanel` 的 tab 状态从 `ok | binary | tooLarge | error` 扩展成 `ok | preview | error`：`preview` 交给新的 `PreviewPane`，可写文本仍然走 CM。

### 4.3 各类型的实现选择

| 类型 | 方案 | 取舍 |
| --- | --- | --- |
| 图片 png/jpg/gif/webp/avif/bmp/svg | `<img src="ecfile://...">`，支持适应宽度 / 1:1 / 缩放 / 棋盘格透明底 | 最简单；SVG 用 `<img>` 引入不执行脚本，天然安全 |
| 视频 mp4/webm | `<video controls preload="metadata">` + Range 协议 | Chromium 不支持 H.265/ProRes，`.mov` 常见 HEVC 会黑屏：监听 `error` 事件，提示「用系统播放器打开」（`shell.openPath`） |
| 音频 mp3/wav/m4a/flac | `<audio controls>` | 同上，无额外成本 |
| PDF | **pdfjs-dist** 渲染到 canvas + textLayer | 见下 |
| Markdown | 复用 `renderMarkdown`，补 baseDir 改写相对图片/链接为 `ecfile://` | 几乎零成本，还能顺手做「预览 / 源码」切换 |
| 代码/文本 | CM6 只读视图（行号、语法高亮、可 ⌘click 跳转），一键切「编辑」 | 复用现有 `loadLanguage` |
| 其他二进制 | 文件信息 + 前 512 字节十六进制 + 系统打开 | 不做完整 hex 编辑器 |

**PDF 为什么不用 Electron 自带的查看器**：
- 自带查看器要 `webPreferences.plugins: true`，且历史上对自定义协议读 PDF 有已知问题（electron#24859），Electron 41 起 PDF 又改成 OOPIF 渲染，出现过宿主窗口拦截内部 frame 导致黑屏的回归（Mattermost 6.3 案例）。把 PDF 显示链路押在宿主配置上不稳。
- 自带查看器无法定制工具条，也拿不到页码/文本，跟「选中行送 AI」的交互接不上。

pdfjs-dist 的成本与注意点：
- 依赖约 1.5MB（含 worker），用 ESM 版本，`GlobalWorkerOptions.workerSrc` 指向本地打包文件，不走 CDN（离线可用）。
- 中文 PDF 需要 `cMapUrl`：已把 `cmaps/` 与 `standard_fonts/` 随包分发到 `resources/pdfjs/`（构建期 `extraResources`），运行期由 `ecfile://asset/cmaps/`、`ecfile://asset/fonts/` 提供（不占端口、可长缓存）。开发期直接读 `node_modules/pdfjs-dist`。
- 已在真实 Electron 里验证：`file://` 页面 + module worker 加载本地 pdfjs，经 `ecfile://` 读 PDF、就地渲染成功；`asset` 分组的 cmap/字体返回 200，非法分组 404。
- 分层渲染：canvas（视觉）+ textLayer（可选中复制）+ annotationLayer（链接）；本需求只要 canvas + textLayer。
- 首屏体验：先渲染第 1 页，其余按滚动懒渲染；>200MB 的 PDF 直接提示用系统打开。

### 4.4 预览与编辑的关系

一个文件只有一种 tab 状态：文本类默认进编辑视图，预览是它的一个开关（Markdown/代码）；二进制类只有预览，没有编辑。这样避免「同一文件开两个 tab」和保存冲突。

### 4.5 是否所有文件操作都收敛到协议？（结论：只收敛读，不收敛写）

「全部走一个自定义协议」看起来优雅：一个寻址方案、fetch 一把梭、天然支持 Range 和流。落地时会把 IPC 换成一套自制 HTTP 文件服务，具体代价：

| 维度 | 读走协议 | 写走协议 | 查询类（list/stat/search/definition）走协议 |
| --- | --- | --- | --- |
| 收益 | 原生元素直接吃 URL（img/video/audio/iframe 的 src），免 base64、免 2MB 上限、自带 Range 与流式解码 | 无。写入只是一次 ≤4MB 的字符串提交 | 无。URL 语义对结构化查询没有加成 |
| 成本 | 一次协议实现 + 类型表 + Range | 要在 `protocol.handle` 里解析 PUT body、拼状态码、把「权限不足/磁盘满/路径越界」映射成 HTTP 错误码，再在渲染端解回业务错误 | 要发明 `/list?rel=`、`/search?q=` 这种 RPC-over-HTTP，本质是把 invoke 包一层 HTTP，机器更多、类型更弱 |
| 风险 | 需 rootToken + realpath 守卫（本来就要） | **新增「URL 可寻址的写入端点」**。当前 `webSecurity: false`，插件配置界面跑在 `ecpkg://` 沙箱 iframe 里，CORS 放行后它能直接 fetch 到写入 URL；`ipcMain.handle` 没有这个面，不暴露 preload 就够不着 | 无额外风险 |

另外三点实操理由：

- **缓存语义会帮倒忙**：`fetch` 默认吃 HTTP 缓存，编辑器 buffer 是权威内容（可能是脏的），必须 `no-store`；等于白白放弃协议唯一的缓存优势。
- **错误信息变粗**：`fetch` 失败只有 `TypeError: Failed to fetch`，写失败的具体原因只能塞进响应体，等于自己造一套错误信封，再在渲染端解一遍。`ipcRenderer.invoke` 抛出的 Error 带原始 message，现在代码里的 `message.error(res.error)` 就是靠这个。
- **原子写**：保存现在的语义是 `writeFileSync` + 返回字节数；将来要做「临时文件 + rename」的原子写，也是 IPC 里几行，协议里得靠自定义 header 表达。

所以推荐的切分是：**字节（媒体/大文件）走协议，结构化与变更走 IPC**。

| 能力 | 通道 |
| --- | --- |
| 图片/视频/音频/PDF 预览字节 | `ecfile://` GET（Range、流式） |
| 文件 stat（kind/mime/size） | `ecfile://` HEAD（轻）或 `editor:stat` IPC，二选一 |
| 文本读取 / 保存 | `editor:read-file` / `editor:write-file` IPC |
| 目录列举、文件名搜索、内容搜索 | IPC（结构化结果） |
| 符号索引、定义解析、跳转 | IPC |
| 系统播放器打开 | IPC（`shell.openPath` 需要主进程） |

「优雅」在调用方统一，而不是传输统一。渲染端加一层薄 facade（`src/renderer/src/lib/fileService.ts`）：

```ts
readText(rel)            → IPC editor:read-file
save(rel, text)          → IPC editor:write-file
stat(rel)                → IPC editor:stat
urlFor(rel, token)       → `ecfile://local/${token}/${encode(rel)}`
list(rel) / searchFiles / searchContent / definition → IPC
```

组件里只认这一层，图片是 `urlFor`、代码是 `readText`，调用点不会看到两套机制。约 40 行，还能顺手把「rootToken 什么时候取、失效了怎么重建」收在一个地方。

如果坚持全协议：可行，但要额外维护「GET/PUT/HEAD + 错误信封 + initiatorOrigin 校验 + no-store」这套自制 HTTP 层，粗估多 1 天，且长期是你一个人维护的私有协议；查询类能力最后还是得回到 IPC，因为文件索引天然是结构化返回。

> 澄清一个容易被误读的点：这里的「HTTP 层」指 `protocol.handle` 的协议处理器，请求在 Chromium 内部被拦截，**不监听任何 TCP 端口、不经过网络栈**，也没有 localhost 地址。它和「主进程起一个 `http.createServer`」是两件事——后者才会占端口、触发系统防火墙放行弹窗、可能撞端口，且对同机任意进程可访问。整套方案不需要任何真实服务端。


---

## 5. 代码跳转

现在 `locateSymbol()` 是 `content.indexOf(needle)` 的字符串首匹配——同名符号、注释里出现的名字都会跳错。分三级能力，按投入递增：

### L1 同文件词法跳转（半天）

- `⌘/Ctrl+点击` 或 `F12`：用 CM6 `syntaxTree(state).resolveInner(pos)` 取词，在本文件内先找 `function|class|const X` 等声明模式，再退化为首次出现。
- 同时把现有 `locateSymbol` 的字符串匹配改成这个版本，避免同名符号、注释里的名字跳错。

### L2 项目符号索引（1~2 天，推荐先做到这）

主进程建一张轻量符号表：`Map<name, { rel, line, col, kind }[]>`。

- 扫描范围与文件搜索共用同一份索引遍历，只索引文本类扩展名。
- 每语言一组正则：
  - TS/JS：`export (async )?(function|class|interface|type|enum|const) Name`；类内方法按缩进 + `name(` 近似。
  - Go：`^func (recv)? Name`、`^type Name`。
  - Python：`^\s*(def|class) Name`。
  - Java/C# 可后补。多语言支持的代价是「近似」，不是「精确」。
- 顺带解析 import/包路径：TS `from './x'` 按扩展名列表补全；Go `"a/b/c"` 按目录后缀匹配。用于「跳转到导入文件」。
- 跳转命中多个定义 → 弹候选列表（文件名 + 行 + 上下文一行），而不是默默取第一个。
- 成本：无新依赖，本仓库 191 个源文件量级是几十毫秒；索引按 root 缓存，与文件名索引共用生命周期。
- 这份索引还能顺手支撑「文件大纲」侧栏（P2 可选）。

### L3 语言服务 / LSP（3~5 天以上，先不做）

- TS/JS：主进程内嵌 `typescript` 的 `LanguageService`（`getDefinitionAtPosition`、`getQuickInfoAtPosition`、`findReferences`），精确到重载和局部变量。typescript 目前是 devDependency，需要移入 dependencies 或确保被打进主进程包（约 +8MB）。
- 其他语言：`vscode-jsonrpc` + `vscode-languageserver-protocol` 写一个最小 LSP 客户端，用户配置 `gopls` / `pyright` 等外部命令，按 workspace 启停进程。要做进程守护、崩溃重启、Windows 路径、初始化参数协商。收益真实，但属于独立子系统。

建议：L1 + L2 覆盖「知道符号名 → 跳到定义」的绝大多数场景；等实际用下来命中率不够，再上 L3，且只做 TS/JS 那一半。

### 跳转定位与高亮

`editor:definition(root, rel, line, col, word)` 返回 `{ rel, line, col } | candidates[]`。渲染进程拿到后：打开/切 tab → `view.dispatch({ selection, scrollIntoView })` → 加一条 `Decoration.line` 临时高亮（1.5s 淡出），比现在的「选中 + focus」更有「跳到了」的感觉。

---

## 6. 改动清单（按目录）

**主进程 `src/main/loop/`**
- `editor.ts`：保留 list/read/write；`binary` 判定改为扩展名优先；新增 `stat`、`search-files`、`search-content`、`open-external` 的 handler。
- 新增 `editorIndex.ts`：文件清单索引 + 符号索引 + 定义解析（文件名搜索与跳转共用）。
- 新增 `editorProtocol.ts`：`ecfile://` 注册、rootToken 映射、Range 响应（结构对齐 `package/uiProtocol.ts`）。

**共享 `src/shared/editor.ts`**
- 新增 `EditorFileKind`、`EditorStat`、`EditorFileHit`、`EditorContentHit`、`EditorSymbol`、`EditorDefinition`、`EditorContextBlock`。

**预加载 `src/preload/index.ts`**
- `api.editor` 增加 `stat / searchFiles / searchContent / definition / rootToken / openExternal`。

**渲染进程**
- `CodeEditorPanel.vue`：tab 状态机加 `preview`、文本选区浮动按钮、⌘P、⌘click、跳转高亮、搜索栏入口。
- 新增 `components/devedit/PreviewPane.vue`（类型路由）、`PdfPreview.vue`（pdfjs）、`FileQuickOpen.vue`、`SearchPanel.vue`、`SymbolIndex` 相关纯函数放 `lib/editorIndex.ts`（便于单测）。
- `ChatComposer.vue`：暴露 `insertText()`，把 `路径:起止行` 插到光标处；
- `ChatView.vue`：`composerContexts` 状态、发送时按输入框里仍存在的引用筛选、`compileContexts()`、发送后清空。
- `DevOverlay.vue`：转发 `add-context`。

**依赖**
- 新增 `pdfjs-dist`（运行时）；`typescript` 仅在走 L3 时移入运行时依赖。文件名模糊匹配不引依赖。

---

## 7. 分期建议

| 期 | 内容 | 粗估 |
| --- | --- | --- |
| P0 | `ecfile` 协议 + stat；图片/音视频/Markdown/代码只读预览；文件名搜索；gutter 勾选 + context chips + 文本注入 | 2~3 天 |
| P1 | pdfjs PDF；内容搜索面板；L1/L2 跳转 + 跳转高亮；tab 状态机收口；单测（索引打分、context 编译） | 2~3 天 |
| P2 | chokidar 增量刷新；文件大纲；TS LanguageService；token 预算与上下文裁剪；服务端结构化 `contexts` | 另议 |

---

## 8. 风险与取舍

1. **上下文只能用字符串注入**：真正干净的形态是服务端加 `contexts` 字段。在那之前，模型看到的只是文本，客户端也无法做「引用角标 → 回跳」的语义解析（只能按 `path:起止行` 正则反解）。
2. **未保存内容与磁盘不一致**：发送的是 doc 快照，模型回读会读到旧内容。必须显式标注「含未保存修改」，否则会出现「你给的代码和我读到的不一样」。
3. **协议安全**：`webSecurity: false` 现在开着，协议不是唯一防线；rootToken + realpath 校验是必须的，否则等于开了任意本地文件读取。
4. **大仓库**：5 万文件上限 + 超时 8s + 截断提示；不要试图做全量 watch。
5. **视频编码**：`.mov`/HEVC 在 Chromium 里放不了，只能引导到系统播放器，别承诺「所有视频都能预览」。
6. **PDF 体积与字体**：pdfjs + cmaps 会多几 MB 安装包；>200MB 文件走系统打开。
7. **符号索引的准确率**：正则索引对重载、同名方法、局部变量无能为力；用「多候选弹窗」保底，别假装精确。
8. **CM6 重绘**：gutter marker 与行高动画要克制，滚动时避免每帧重建 DOM（`GutterMarker` 复用、`RangeSet` 不可变更新）。

---

## 9. 需要你拍板的三件事（已按默认选项落地）

1. **PDF 走 pdfjs 还是先接系统打开？** 已选 pdfjs，并补齐中文 CMap / 标准字体（详见 4.3）。
2. **跳转做到 L2 还是直接上 TS LanguageService？** 已做到 L2，L3 单独立项。
3. **服务端要不要加 `contexts` 字段？** 暂按文本注入实现，加字段属长期形态，需和 `chengzi-agent-server` 同步发版。

---

## 10. 落地结果（v1 已实现）

按「先调研、再实现」的顺序，v1 已按本方案完成，默认选项为：PDF 用 pdfjs、跳转做到 L2、服务端暂不改（上下文以文本前缀注入）。

| 能力 | 实现落点 |
| --- | --- |
| 选中区域送对话 | `CodeEditorPanel.addSelectionToChat`（文本选区 + 选区上方浮动按钮）、`shared/editorSearch.ts`（合并/封顶/编译）、`ChatComposer.insertText()` + `ChatView.send` |
| 文件名 / 内容搜索 | `main/loop/editorIndex.ts`（纯 Node 遍历，30s TTL；内容按字节扫描，无外部命令）、`FileQuickOpen.vue`（⌘P / ⌘⇧F） |
| 多格式预览 | `main/loop/editorProtocol.ts`（`ecfile://`，Range/206、token、来源校验；`ecfile://asset` 供 pdfjs 中文 CMap/标准字体）、`PreviewPane.vue`、`PdfPreview.vue`（pdfjs + 分页/缩放） |
| 代码跳转 | `editorIndex.definitionOf`（L2 符号索引，同文件优先、测试文件降权、多候选择）+ `CodeEditorPanel` 的 ⌘click / F12 与 `jumpToLine` 高亮 |

统一入口是 `lib/fileService.ts`：组件只认这一层，读字节走协议、读写与查询走 IPC（与 4.5 的结论一致，也不占任何端口）。

回归测试：`node tests/editor-context.test.mjs`（27 项：排序、合并封顶、编译格式、路径守卫、类型判定、文件/内容搜索、符号表与跳转）。


### v1.1 调整：保留浮窗，输入框引用可回跳

- 试过把编辑器改成对话区底部停靠面板（EditorDock），实际使用中把编辑器挤得太矮、对话区也被压缩，已回退为原来的全屏浮窗 `DevOverlay.vue`（遮罩 + 居中圆角浮层），关闭后焦点回到输入框。
- **新增输入框引用回跳**：`ChatInput.vue` 把 `路径:起止行` 装饰成可点标签（手型 + 悬停高亮 + title），`mousedown` 时解析成 `EditorLineRef` 抛出；`ChatView.openEditorAt()` 打开浮窗并 `openFile(rel, { line, toLine })`，落到原行并在有结束行时选中整段。
- 新增共享类型 `EditorLineRef`、`EditorOpenTarget`（`src/shared/editor.ts`）；`editorPulse.jumpToLine` 支持 `toLine`；编辑器 Esc 先关文件树菜单/快捷搜索，不再连带关闭浮窗。
- **引用只可打开 / 删除，不可编辑**：`ChatInput` 把引用渲染成 replace 装饰 + widget 卡片（`文件名 (起止行)`，前面带 ×），文字被卡片遮住，光标无法进入、也不能局部改字；点卡片打开编辑器，点 × 或贴着卡片按 Backspace/Delete 一次删掉整段。另用 `atomicRanges` 保证方向键整段跳过，`changeFilter` 兜底拦掉任何局部改动。
