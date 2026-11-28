import type { BuiltinToolDefinition } from '../../types'
import { runShellExec } from '../lib/shell'

export const shellExecTool: BuiltinToolDefinition = {
  name: 'shell_exec',
  version: '1.0.0',
  description:
    '在工作目录执行命令。默认就是真实终端（node-pty），会话会显示在终端面板里，用户看得见也能关；输出里的 ANSI 控制符会被剥掉。\n\n' +
    '执行模型：前台跑，超过 timeout（毫秒，默认 120000，最大 600000）还没结束就自动转成后台任务——进程不会被杀、输出和状态都保留，返回 task_id/shell_id，用 bash_output 读、kill_shell 停。显式传 run_in_background: true 则立即返回后台任务。\n\n' +
    '长任务一律用 run_in_background，不要用 nohup、setsid、disown 或结尾 & 去模拟后台：那样进程会脱离会话，面板上看不到、也没有 bash_output/kill_shell 生命周期，还不受后台配额管理。\n\n' +
    '拒绝提权、关机和写磁盘设备；删除文件请用 rm 工具而不是 rm 命令。',
  parameters: [
    { name: 'command', type: 'string', description: '要执行的命令', required: true },
    {
      name: 'cwd',
      type: 'string',
      description: '工作目录内的相对路径，默认当前工作目录',
      required: false
    },
    {
      name: 'timeout',
      type: 'integer',
      description:
        '前台等待毫秒数，默认 120000（120 秒），最大 600000。到点仍未结束会自动转后台，而不是杀掉进程',
      required: false
    },
    {
      name: 'description',
      type: 'string',
      description:
        '命令用途的简短说明（5-10 个字），显示在终端页签上，让用户一眼看出这个终端在跑什么。例如「启动开发服务器」「安装依赖」',
      required: false
    },
    {
      name: 'run_in_background',
      type: 'boolean',
      description:
        'true 表示在后台启动，立即返回 task_id/shell_id。之后用 bash_output 读输出、kill_shell 结束；不要轮询',
      required: false
    },
    {
      name: 'max_output_tokens',
      type: 'integer',
      description: '本次返回的 token 上限，默认 10000；超长输出保留首尾',
      required: false
    }
  ],
  run(args, ctx) {
    return runShellExec(args, ctx.workspace)
  }
}
