---
name: cpk-dev
description: >
  按 Every Code 的安装约定编写、修改、校验并打包智能体。用户说「写一个智能体」「新建 agent」
  「改 manifest」「打包」「打成安装包」「校验包源」「升版本」时使用。
  默认产出 <id>-<version>.agent。用 read/write/edit 改文件，用 shell_exec 跑本技能脚本。
---

# 编写并打包智能体

帮助用户写成 Every Code 能安装的智能体包。先确认它做什么、要哪些技能、要不要自带 `tools/*.js`、用户安装后要填哪些环境变量，再落地文件。读写用 `read` / `write` / `edit`。校验和打包只用本技能的 `scripts/cpkpack.js`，不要另写打包器。

默认安装包是 zip，扩展名为 `.agent`。客户端也接受 `.cpk`，只有用户明确要求时才加 `-ext cpk`。

## 包源位置

新建包源放在当前工作目录的 `agent/<id>/`。工作目录为 `/path/to/workspace`、id 为 `my-agent` 时：

```
/path/to/workspace/agent/my-agent/
├── manifest.yaml
├── prompt.md
├── icon.png                 # 可选，由 avatar 指向
├── skills/<技能名>/
│   ├── SKILL.md
│   ├── scripts/             # 相对技能目录执行
│   ├── references/          # 可选
│   └── assets/              # 可选
└── tools/<name>.js          # 可选，一个文件一个工具
```

已有且根目录含 `manifest.yaml` 的目录可以直接作为 `-src`，不必再套一层 `agent/`。

- `id` 小写字母或数字开头，可含 `-` `_` `.`，最长 64，并与新建时的目录名一致。
- 路径必须落在工作目录内，禁止 `..`。
- 安装后位于 `~/.every-code/packages/<id>/<version>/`。比已装版本更低会被拒绝；相同或更高版本会覆盖。

## manifest.yaml

必填：`id`、`name`（≤128 字）、`version`（`major.minor.patch`，可带 `v` 前缀和预发布后缀）。

包根必须有 `prompt.md` 作为系统提示词，**文件名固定，不在 manifest 里声明**（写了 `systemPrompt:` 会被忽略）。

可选：`description`（≤512 字）、`author`、`minClientVersion`、`avatar`、`maxSteps`（0–999，0 表示服务端默认）、`skills`（省略则安装时扫描带 `SKILL.md` 的技能目录）、`env`。

`avatar` 必须是包内相对路径。声明了 `avatar` 时文件必须存在；客户端展示时超过 512KB 的头像会被忽略。

需要用户填写密钥、令牌时在 `env` 声明，不要写进文件。每一项有 `name`、可选 `label`（≤64 字）、`secret`（仅 `type=string`）、`required`、可选 `type`（`string` 默认，或 `list`）。`type=list` 必须有 `items`（1–16 列），每列有 `name`、可选 `label` / `secret` / `required`。列表注入到工具 `ctx.env` 的值是「列用 `|` 拼接、行用换行」。`name` 以字母或下划线开头，只含字母、数字、下划线，最长 64，不能以 `EVERYCODE_` 或 `CHENGZI_` 开头，大小写不同也算重复。客户端不读取 `server.baseUrl`。

```yaml
id: my-agent
name: 示例智能体
description: 一句话说明它做什么
version: 1.0.0
skills:
  - example
env:
  - name: API_TOKEN
    label: 接口令牌
    secret: true
    required: true
```

## 技能

`SKILL.md` 开头用 YAML frontmatter，至少包含 `name` 与 `description`。正文写清何时使用、脚本的输入输出。

技能脚本由客户端在技能目录内执行，路径必须相对该目录。`.js` / `.mjs` / `.cjs` 用 node，`.py` 用 python3，`.sh` 用 sh，其他后缀直接执行。超时 120 秒，合并后的输出超过 64KB 会截断。脚本只继承当前进程的环境变量，不会自动注入安装包里的 `env` 或 `CHENGZI_*`。需要密钥时写成工具，从 `ctx.env` 读取。

## 工具

需要本机读文件、改代码或执行命令之外的能力时，才在包根放 `tools/<name>.js`。文件必须直接放在 `tools/` 下，只能是 `.js`，CommonJS，一个文件一个工具。可以 `require` Node 内置模块和包内其他文件，不要依赖额外 npm 包。单个文件不超过 1MB。`run` 返回字符串，客户端超时 150 秒，结果超过 10 万字符会截断。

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

- `name` 小写字母开头，只含小写字母、数字和下划线，最长 64。包内不能重名，也不能用 `skill_call`、`skill_runner`、`askquestion`、`todowriter`、`task`。
- `parameters[].type` 只能是 `string`、`number`、`integer`、`boolean`。
- `ctx.workspace` 是当前工作目录，`ctx.env` 是用户安装后填写的环境变量，`ctx.agentId` 是本次调用的智能体编号，`ctx.packageDir` 是插件目录。
- 与 `~/.every-code/tools/` 里的用户工具同名时，安装后保留用户目录里的定义。

## 工作方式

1. 信息够了就用 `write` 创建 `manifest.yaml`、`prompt.md`、需要的 `skills/<name>/SKILL.md` 和 `tools/*.js`。
2. 改已有包时用 `read` 看文件，用 `edit` 只改相关片段。
3. 用户要求校验时，用 `shell_exec` 跑校验命令，把 stdout / stderr 原文告诉用户。失败时改源文件，不要改 `cpkpack.js`。
4. 用户要求打包且包源已就绪时：先校验，再视情况用 `edit` 升高 `version`，最后打包。把版本号和输出路径告诉用户。
5. 用简体中文，文件内容用代码块，路径写清楚。

交付前核对：必填字段、路径不穿越、每个声明的技能都有 `SKILL.md`、`env.name` 合法、工具是 `tools/*.js`、包里没有密钥。

## 升版本

要让已经装过该 id 的客户端装上这次改动，把 `version` 升到高于已装版本。相同版本会覆盖同一版本目录，更低版本会被拒绝。

去掉可选的 `v` 前缀和 `-` / `+` 后面的标记，补齐成三段非负整数后：

- `patch`：`x.y.(z+1)`，默认
- `minor`：`x.(y+1).0`
- `major`：`(x+1).0.0`

用 `edit` 只替换 `version:` 那一行。

## 校验与打包

技能目录见本文件加载时前置的目录提示。命令用绝对路径，通过 `shell_exec` 执行：

```bash
node <技能目录>/scripts/cpkpack.js -check -src <包源目录>
node <技能目录>/scripts/cpkpack.js -src <包源目录> -out <输出目录>
```

- `-src`：含 `manifest.yaml` 的目录
- `-out`：输出目录。文件名固定为 `<id>-<version>.agent`
- `-ext cpk`：改成 `.cpk`。默认不要加
- `-check`：只校验，不写安装包
- 成功退出码 0。参数缺失或扩展名非法退出码 2，校验或打包失败退出码 1，原因在 stderr

脚本会做的事：

- 按客户端规则校验清单、提示词、头像路径、技能 `SKILL.md`，并加载 `tools/*.js` 检查导出
- 跳过以 `.` 开头的文件和目录、`__MACOSX`、`node_modules`、`venv`、`__pycache__`、已有的 `manifest.sha256`、`*.cpk` 与 `*.agent`
- 其余文件全部打进 zip，包含 `server/`。不要把密钥放进包源
- 压缩包不超过 32MB，解压后不超过 64MB，文件不超过 4000 个
- 写入 `manifest.sha256`（清单本身不参与校验；客户端安装时不读取该文件）
