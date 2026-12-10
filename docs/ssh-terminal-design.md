# SSH 维护与远程终端设计（统一会话版）

目标：新增 SSH 服务器维护页面；已维护的服务器可以从详情面板的终端图标下拉里一键连接；AI 对话能操作当前打开的终端。**所有终端操作走同一套会话逻辑**——AI 的 shell_exec、用户的终端页签、SSH 会话共用一个注册表和一组读写原语，工具只是不同的入口，杜绝两套操作逻辑。

全部在客户端闭环，不改服务端。

---

## 1. 现状问题：为什么必须先统一

现在的终端能力实际是两套并行实现：

| | 用户终端页签 | AI 的 shell_exec 会话 |
| --- | --- | --- |
| pty 归属 | `main/terminal/index.ts` 的 `sessions` Map | `shell.ts` 内部自持 |
| 输出缓冲 | Session.buffer（回放用） | `sessionText()` 另一份 + output spool 文件 |
| 广播路径 | queue/flush → broadcastAll | aiTerminal 桥接 → `externalSessions` 又一份批处理 |
| 写入 | IPC write | write_stdin |
| 读取 | 无工具 | bash_output |
| 归属/只读判断 | 分散在 writeInput、attach、list 三处 | 同样分散 |

后果：SSH 会话无论挂在哪边都要再抄一遍 buffer/广播/对账代码；AI 与用户页签互不可见（AI 接不上用户正开着的 ssh/python 交互现场）；只读判断写了两遍。**先合并成一套，SSH 才有干净的位置。**

---

## 2. 统一会话注册表（核心改造）

新建 `src/main/terminal/session.ts`，成为**全应用唯一的 pty 会话所有者**：

```ts
export type SessionOrigin = 'user' | 'ai' | 'ssh'

export interface TerminalSession {
  id: string
  origin: SessionOrigin
  title: string
  cwd: string            // ssh 会话存 user@host
  remote?: string
  cols: number
  rows: number
  alive: boolean
  /** 只读约束作用在「用户键盘」上：AI 镜像页签用户不能敲，AI 工具仍可写 */
  userWritable: boolean
  proc: PtyLike          // 本地 node-pty / ssh2 适配层，同一接口
  buffer: string         // 唯一一份回放缓冲
  pending: string        // 唯一一份输出批
  flushTimer: ... 
}

export const sessionRegistry = {
  create(kind, opts): TerminalSession     // local | ssh | ai-background
  list(): TerminalSessionInfo[]
  attach(id, cols?, rows?): { info, replay }
  write(id, data, source: 'user' | 'ai'): void
  readTail(id, since?): { text, nextSince }
  resize(id, cols, rows): void
  kill(id): void
}
```

规则收敛到注册表一处：

1. **buffer / 输出批 / 广播只有一份**：所有来源的 onData 都走同一条 queue → flush → broadcastAll。
2. **写入校验只有一处**：`source === 'user' && !userWritable` 时拒绝（AI 镜像页签的键盘）；AI 工具来源（`source: 'ai'`）可以写任何活会话——包括 AI 自己的 `bash_N` 和用户点亮的终端页签。
3. **上限淘汰只有一处**：`TERMINAL_MAX_SESSIONS` 按注册表全体计数。
4. **进程管理器登记只有一处**：本地会话（user/ai）登记 pgid；ssh 会话无本地 pgid，跳过，避免误杀本地进程树。

### 旧链路如何并入

| 旧实现 | 去向 |
| --- | --- |
| `shell.ts` 里 AI 会话的 pty 创建与持有 | 改调 `sessionRegistry.create('ai', …)`，返回的 uuid 映射回 `bash_N` 别名（服务端契约不变） |
| `bash_output` / `write_stdin` / `kill_shell` | 改为 `registry.readTail / write / kill` 的薄封装，`bash_N` 别名照旧解析 |
| `aiTerminal.ts` 桥接 + `terminal/index.ts` 的 `externalSessions` | **整体删除**——镜像页签不再是「外部会话特例」，AI 会话本来就在注册表里，页签渲染直接读它 |
| output spool 文件（`output_path`） | 保留：注册表提供 onData 钩子，shell_exec 包装层继续边跑边写文件，`read`/`grep` 用法不变 |
| 用户页签 IPC（create/attach/list/write/resize/kill） | 全部改走注册表，协议字段不变 |

---

## 3. SSH 接入：只多一种 proc 实现

统一之后，SSH 不需要自己的会话管理——它只是注册表的第三种 `proc`：

- 新建 `src/main/ssh/sshPty.ts`，用 `ssh2`（纯 JS 库）建连，包装成 pty 同构接口：

```ts
export interface PtyLike {
  pid: number
  write(data: string): void
  resize(cols: number, rows): void     // ssh2 → stream.setWindow
  kill(): void
  onData(cb): void
  onExit(cb): void                     // 断开 → exitCode 255
}
```

- 不用本地 `ssh` 命令起 pty：保存的密码无法可靠注入密码提示，「快速连接」名不副实；ssh2 纯 JS 无原生编译负担。
- 会话标题 = profile.name，`cwd` 存 `user@host`；keepalive 15s；首次连接做主机指纹确认，之后不匹配即拒绝。
- 凭据（密码 / 私钥口令）用 `safeStorage.encryptString` 加密存 `userData/ssh-profiles.json`；Linux 无密钥环时明示风险。

---

## 4. 数据模型与通道

```ts
// src/shared/ssh.ts
export interface SshProfile {
  id: string
  name: string
  host: string
  port: number            // 默认 22
  username: string
  authType: 'password' | 'key'
  keyPath?: string
  hasSecret: boolean      // 永不回传明文
  createdAt: number
  lastConnectedAt?: number
  hostFingerprint?: string
}
```

| 通道 | 语义 |
| --- | --- |
| `ssh:list` / `ssh:save` / `ssh:delete` / `ssh:test` | 维护页 CRUD 与连接测试 |
| `terminal:create` 扩展 `sshProfileId?` | 连接 = 开一个 origin 为 ssh 的注册表会话 |
| `terminal:active`（新，send） | 渲染层切页签/attach 时上报激活会话 id；主进程记 `activeTerminalId` |
| `TerminalSessionInfo` 扩展 `kind: 'local'\|'ssh'`、`remote?` | 列表与工具输出展示 |

`TerminalChannel` 协议其余字段不变，TerminalPanel / TerminalTabView 零改动。

---

## 5. 终端图标下拉：快速连接

`NewTabMenu` 二级菜单追加「SSH 连接」分组：

```
┌──────────────────────────┐
│ 打开浏览器      内嵌网页   │
│ 打开终端        本地 shell │
│ ──────────────────────── │
│ SSH 连接                  │
│ 🖥 prod-01   root@1.2.3.4 │
│ ＋ 维护服务器…            │
└──────────────────────────┘
```

- 点服务器 → `openTerminalTab({ sshProfileId })` → 注册表建 ssh 会话，当前目录桶新增页签；
- 无配置时显示「去维护页面添加」；
- 页签对账改动：`detailPanelStore.reconcile()` 从「按 cwd 过滤」改为「按会话 id 对账」（活会话全集按 id 建 Map，持久化页签按 `terminalSessionId` 匹配）。SSH 会话没有本地 cwd，按 id 对账才能停留在被打开的目录桶里，切目录不搬家、不重复。

---

## 6. SSH 维护页面

- 路由 `/ssh`（`name: 'ssh'`，不依附空间），`WorkspaceNav` 新增入口 + `SidebarColumn.active` 扩展 `'ssh'`。
- `src/renderer/src/views/ssh/SshView.vue`：

| 区块 | 内容 |
| --- | --- |
| 列表 | 卡片：名称、user@host:port、认证方式、最近连接、在线状态点（注册表里有该 profile 的活会话即亮）；连接 / 编辑 / 删除 |
| 编辑弹窗 | 名称、主机、端口、用户名、密码或私钥路径 + 口令；保存前「测试连接」 |
| 空状态 | 引导添加 |

- 「连接」= 切回对话页 + 建页签，一次点击完成。
- 删除配置不杀活会话；区块遵循 `ui-block-custom-css.mdc`（`ssh-list`、`ssh-profile-card`、`ssh-editor` 专属类）。

---

## 7. AI 操作终端：同一套逻辑的入口

统一后，AI 工具全部是注册表原语的薄封装，**没有任何一条独立的操作路径**：

> **实现收敛（2026-12-09）**：不再单独提供 `terminal_read` / `terminal_write`。
> AI 面向终端的工具只保留 **`shell_exec` 一个**，通过可选参数 `session_id` 合并原有两个工具的能力：
> `session_id` 传 `"active"` 用当前激活页签、传具体会话 id 用指定页签、传 `"new"` 强制新建本机终端，
> 命令写进该终端并返回新增输出；`raw: true` 用于原始按键（Ctrl+C / REPL / vim）。
> 不传 `session_id` 时一律「新建 AI 会话 + 只读镜像页签」，客户端**不做任何隐式沿用**。
>
> **自主选择终端（2026-12-10 改版）**：早先客户端按 `conversationId` 记住上次执行命令的终端，
> 省略 `session_id` 时自动沿用。这等于客户端替模型做决定，模型看不到「有哪些终端」。现在改为：
> 工具结果里回显 `session_id / terminal`，模型要同一终端连续操作时**显式**重新传这个 id；
> 用户把某个终端「交还给 AI」，也只是一条提示——沿用与否仍由模型自己决定。
>
> **会话发现（2026-12-10）**：模型不再只能从上次结果里反推 id。新增只读工具 `shell_session_list`，
> 一次列出 `terminals`（用户本地 / SSH 页签，带 `active` 标记）与 `backgrounds`（后台任务，
> 带 `shell_id` 与 `write_stdin` 用的数字 `session_id`），模型据此决定 `shell_exec` 传哪个 `session_id`。
> 它只是把注册表已有信息摊开，不新增任何操作路径；AI 镜像页签不出现在列表里（无法再执行命令）。

| 工具 | 注册表原语 | 目标 |
| --- | --- | --- |
| `shell_session_list` | `listAll` + 后台任务表 | 只读列出可操作的终端与后台任务及其 id |
| `shell_exec`（不传 session_id / 传 `"new"`） | `create('ai')` | 新建 AI 会话（bash_N 别名不变），过程实时镜像为只读 AI 页签 |
| `shell_exec`（传 session_id） | `write(source:'ai')` + `readTail` | 在 `activeTerminalId` 或指定会话里执行命令并取回新增输出；本地 / SSH 一视同仁 |
| `bash_output` | `readTail` | 按 shell_id 读自己的会话 |
| `write_stdin` | `write(source:'ai')` | 按 shell_id 写自己的会话 |
| `kill_shell` | `kill` | 杀自己的会话 |

要点：

1. `shell_exec` 的两种模式共用同一套注册表原语、校验和回放缓冲，没有第二条操作路径；终端的实时展示由目标页签本身（session_id 模式）或只读 AI 镜像页签（新建模式）承担。
2. 「当前终端」= 主进程的 `activeTerminalId`（用户切页签时上报）。用户点亮哪个页签，`session_id: "active"` 就操作哪个现场。
   省略 `session_id` 时既不跟随激活页签、也不沿用历史，直接新建——是否锁定某个终端完全由模型显式传 `session_id` 决定。
3. 工具输出首行带上下文（`当前终端: prod-01 (ssh root@1.2.3.4)`），模型不用猜对象。
4. 只读语义只有一条：`userWritable=false` 只拦用户键盘，不拦 AI——AI 镜像页签本来就是给用户围观的。

### 安全与风险

| 风险 | 处置 |
| --- | --- |
| AI 向生产机执行危险命令 | 统一走 `guardShellCommand`；工具描述里明确约束，raw 模式仅用于交互按键 |
| 终端 buffer 含用户手敲密码 | readTail 输出过 `redactOutbound`，`password:` 提示后的单行打码 |
| 主机指纹变更 | 首次确认 + 不匹配拒绝，维护页可清除指纹重连 |
| 密码落盘 | safeStorage 加密，Linux 无密钥环明示警告 |
| 会话膨胀 | 注册表统一计数，复用 TERMINAL_MAX_SESSIONS |

---

## 8. 涉及文件清单

**新增**：`src/main/terminal/session.ts`（注册表）、`src/main/ssh/{index,sshPty}.ts`、`src/shared/ssh.ts`、`src/renderer/src/{api/ssh.ts,stores/sshStore.ts,views/ssh/SshView.vue,components/icons/SshIcon.vue}`、`src/main/loop/tool/builtin/lib/terminalTarget.ts`、`tests/ssh-*.test.mjs`、`tests/terminal-registry.test.cjs`。

**修改**：`src/main/terminal/index.ts`（改走注册表）、`src/main/loop/tool/builtin/lib/shell.ts`（pty 持有移交注册表，保留 spool/编号）、`src/main/loop/tool/builtin/{bash_output,write_stdin,kill_shell}.ts`（改薄封装）、`src/shared/terminal.ts`（create/SessionInfo 扩展）、`src/renderer/src/stores/detailPanelStore.ts`（按 id 对账）、`NewTabMenu.vue`、router、`WorkspaceNav.vue`、`SidebarColumn.vue`、`builtin/index.ts`、preload、`package.json`（+ssh2）。

**删除**：`src/main/loop/tool/builtin/lib/aiTerminal.ts` 及 `terminal/index.ts` 的 `externalSessions` 全部特例代码。

---

## 9. 里程碑

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| M1 | 注册表落地：shell_exec 一族迁移、aiTerminal 桥接删除、页签行为回归 | 单测：读写校验、bash_N 别名、淘汰；实测 AI 页签/用户页签/进程管理器不回归 |
| M2 | SSH 模块：sshPty 适配、profile 存储、IPC、terminal:create 扩展 | 本机 sshd 实测连接/回放/resize/断线 |
| M3 | 维护页面 + 导航 + 下拉快速连接 + 按 id 对账 | 增删改查、一键连接、切目录页签稳定 |
| M4 | shell_exec 的 session_id / raw 模式 + activeTerminalId | AI 实测：接上用户已开的 ssh 现场执行命令、切页签目标跟随 |
| M5 | 端到端回归 | 独立窗口、AI 镜像、停用开关 |

M1 是前置：不先统一会话层，M4 就会变成第二套逻辑。
