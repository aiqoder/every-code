import type { BuiltinToolDefinition } from '../../types'
import { runShellExec } from '../lib/shell'

export const shellExecTool: BuiltinToolDefinition = {
  name: 'shell_exec',
  version: '1.1.0',
  description: [
    '- 在工作目录执行命令。`session_id` 不为 `new` 时，`cwd`、`run_in_background` 无效。',
    '- `server` 指定一台已保存的 SSH 服务器（name 或 id）：连接并注册成 SSH 终端会话；有 `command` 就在里面执行，没有就只连接并返回 `session_id`。`server` 与 `session_id` 二选一（`new` 除外）。',
    '- 前台等待超过 `timeout` 仍未结束则转后台（不杀进程）；长任务应直接 `run_in_background: true`。之后用 `bash_output`、`kill_shell` 读写与结束，勿用 nohup/setsid/disown/& 脱离托管。',
    '- 输出过大时只回首尾预览，完整内容在 `output_path`；拒绝提权、关机与写块设备；',
    '- 无法判断用户要使用哪个终端时使用 `AskQuestion` 工具询问用户，并根据用户选择返回 `session_id`',
    '- 删除文件用 `rm` 工具而非 shell；上传下载远端文件用 `shell_file`。'
  ].join('\n'),
  parameters: [
    {
      name: 'command',
      type: 'string',
      description: '要执行的命令文本。给 `server` 且只想连接时可省略',
      required: false
    },
    {
      name: 'server',
      type: 'string',
      description:
        '已保存的 SSH 服务器 name 或 id。连接（或复用）该服务器的终端会话；与 `session_id` 二选一。来自 shell_session_list 的 servers 段',
      required: false
    },
    {
      name: 'session_id',
      type: 'string',
      description:
        '`new` 新建本机终端；`active` 用户正在查看的终端（可能是ssh服务器终端）；传入上次返回的 `session_id` 沿用该终端。用 `server` 连接 SSH 时不要同时传',
      required: false
    },
    {
      name: 'cwd',
      type: 'string',
      description: '相对工作目录的路径，默认当前工作目录',
      required: false
    },
    {
      name: 'cols',
      type: 'integer',
      description: '配合 `server`：新建 SSH 终端的列数，默认 120',
      required: false
    },
    {
      name: 'rows',
      type: 'integer',
      description: '配合 `server`：新建 SSH 终端的行数，默认 30',
      required: false
    },
    {
      name: 'timeout',
      type: 'integer',
      description: '前台等待毫秒数，默认 120000，最大 600000',
      required: false
    },
    {
      name: 'description',
      type: 'string',
      description: '终端页签标题，5–10 字，如「启动开发服务器」',
      required: false
    },
    {
      name: 'run_in_background',
      type: 'boolean',
      description: 'true：立即后台执行并返回 shell_id',
      required: false
    },
    {
      name: 'raw',
      type: 'boolean',
      description:
        '须配合 `session_id`：true 时 `command` 为原始按键（Ctrl+C 用 `\\u0003`），不追加回车，安静后返回',
      required: false
    }
  ],
  run(args, ctx) {
    return runShellExec(args, ctx.workspace)
  }
}
