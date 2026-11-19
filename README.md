> 本项目依托橙子ai平台而开发，软件并不负责agent推理，所有推理都在橙子ai服务端进行，本平台会存储您的数据以提高服务质量，这点你必须清楚。

# Every Buddy 是什么

- 一个基于agent包理念的agent平台工具
- 没有任何agent引擎
- 不支持任何单独使用tools、skills
- 他还只是一个孩子

## 工作空间

顶部有「主窗口 / 智能体 / 设置」三个页签。工作空间在主窗口里管理，对话和任务都挂在工作空间下。

- 空间在上，目录在下：一个空间可以登记多个本机目录，并从中选一个作为当前目录。目录只是空间内部的分组，不是空间本身。
- 空间名称、描述和图标保存在服务端，登录后各设备看到的是同一份。
- 每个空间有独立的编号。对话、任务按空间隔离，切换空间只看到本空间的数据；对话在空间内再按目录分组。
- 空间与本机目录的对应关系只存在本机，不上传服务端；同一空间在不同电脑上可以对应不同目录，同一目录也可以出现在多个空间里。
- 旧版本按单个目录保存的数据会迁移成该空间下的一个目录，不会为每个目录新建空间。
- 旧版本按目录保存的对话和本地任务：服务端的旧对话在登录后会按目录归属到空间，多个历史目录都并入同一个空间，服务端按用户和客户端保证不重复导入、不覆盖已归属的数据；旧版本本机 `schedules.json` 里的定时任务不会自动上传，需要在对应空间的任务页点「导入旧任务」确认。导入只读取原文件、不修改或删除，只导入执行目录属于当前空间已登记目录的条目，且默认设为暂停；旧文件里的历史运行记录仍留在本机原文件，不会上传到服务端。

服务端需要同步使用本次的 `chengzi-agent-server` 代码，并开启 AutoMigrate，或手动部署新增的 workspace 相关表和列。桌面端启动时不会自动重启或部署服务端，请先升级服务端再使用工作空间功能。

## 工具

软件自带编程助手，它的读文件、改代码、执行命令工具位于 `resources/builtin-agents/coding-agent/`，随软件发布，启动时自动加载。内置智能体的提示词和技能正文由服务端硬编码，客户端只执行它的工具调用。用户也可以把同样格式的 `.js` 直接放进 `~/.every-code/tools/`。

## 自定义工具

工具只能用 `.js`，一个文件定义一个工具，格式固定为 CommonJS：

```js
module.exports = {
  name: 'echo',
  description: '回显文本',
  parameters: [
    { name: 'text', type: 'string', description: '要回显的内容', required: true }
  ],
  async run(args, ctx) {
    return String(args.text ?? '')
  }
}
```

- `name` 以小写字母开头，只含小写字母、数字和下划线。
- `parameters[].type` 只能是 `string`、`number`、`integer`、`boolean`。
- `run` 返回字符串，超时 150 秒。`ctx.workspace` 是当前工作目录，`ctx.env` 是本插件的配置值，`ctx.agentId` 是本次调用的智能体编号，`ctx.packageDir` 是插件目录。
- 可以 `require` Node 内置模块。不要依赖额外的 npm 包。
- 文件直接放在 `~/.every-code/tools/`。子目录、`.ts` 和其他后缀不会加载。
- 配置值只能用 `ctx.env`（或运行期注入的同名环境变量）取。工具不负责读配置文件：不要去找它、也不要按目录拼路径猜它。

插件包里的 `tools/*.js` 使用同一格式，安装后和用户目录里的工具一起注册。同名时保留用户目录里的定义。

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

安装到 `~/.every-code/packages/`。登录后会把提示词、技能和工具同步到服务器。技能和工具都走 websocket，由这台电脑读取技能目录并执行 `.js` 工具。

### 内置智能体

内置智能体由服务端硬编码（`chengzi-agent-server/internal/builtinagent`），标识统一以 `eb_agent_` 开头，当前有一个编程助手 `eb_agent_coding_agent`：

- 提示词、技能清单和技能正文都由服务端提供，不落库、不随请求下发；只有工具调用和技能脚本经 WebSocket 发到在线客户端执行。
- 用户在自己的客户端看不到内置智能体：不出现在「智能体」页，也不在对话页的智能体下拉里。没有选择智能体时，聊天默认使用内置编程助手。
- `eb_agent_` 前缀和旧版本同步出去的 `coding-agent` 都保留给内置智能体，用户不能创建同标识的智能体；服务器上已经存在的同名旧记录会在列表里隐藏。
- 客户端只保留工具执行代码，位于 `resources/builtin-agents/coding-agent/`，打包后从 `app.asar.unpacked/resources/builtin-agents/` 读取（`electron-builder.yml` 的 `asarUnpack: resources/**`），工具模块保持为真实文件。
- 客户端不再为内置智能体保存服务器编号；旧索引里的编号会在启动迁移时清掉，旧安装目录保留但不参与加载。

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

- 值存 `~/.every-code/env/<插件 id>.json`，权限 600，**不在插件目录里**。
- 工具只能通过 `ctx.env` / 同名环境变量取自己那份，不同插件的值互不可见。
- 工具结果回给上游之前，已保存的值会被替换成 `***`。
