import type { BuiltinToolDefinition } from '../../types'
import { runShellFile } from '../lib/shellFile'

/**
 * SFTP 文件传输：在「本地工作目录」与「远端 SSH 服务器」之间上传 / 下载 / 列目录 / 建目录。
 *
 * 与 shell_exec 分工：shell_exec 跑命令（含连 SSH），shell_file 专门传文件。
 * 远端删改暂不开放，需要时在 shell_exec 里用 mv/rm。
 */
export const shellFileTool: BuiltinToolDefinition = {
  name: 'shell_file',
  version: '1.0.0',
  timeoutMs: 600_000,
  description: [
    '通过 SFTP 在本地工作目录与 SSH 服务器之间传文件。',
    '- `server`（SSH 服务器 name 或 id）与 `session_id`（已连接的 SSH 会话）二选一；给 `server` 会自动连接（或复用）并回填 `session_id`。',
    '- `action`：`upload` 本地→远端；`download` 远端→本地；`list` 列远端目录；`mkdir` 建远端目录。',
    '- `local_path` 相对工作目录，不能越界；`remote_path` 是远端路径。',
    '- 远端删改不在此工具，需要时用 shell_exec 执行 mv/rm。'
  ].join('\n'),
  parameters: [
    {
      name: 'action',
      type: 'string',
      description: 'upload / download / list / mkdir',
      required: true
    },
    {
      name: 'server',
      type: 'string',
      description:
        '已保存的 SSH 服务器 name 或 id；与 session_id 二选一。来自 shell_session_list 的 servers 段',
      required: false
    },
    {
      name: 'session_id',
      type: 'string',
      description: '已连接的 SSH 会话 id；与 server 二选一',
      required: false
    },
    {
      name: 'local_path',
      type: 'string',
      description: 'upload / download 时的本地路径，相对工作目录，不能越界',
      required: false
    },
    {
      name: 'remote_path',
      type: 'string',
      description: '远端路径。download/list 时是源；upload/mkdir 时是目标',
      required: false
    },
    {
      name: 'recursive',
      type: 'boolean',
      description: 'mkdir 时逐级创建目录',
      required: false
    },
    {
      name: 'limit',
      type: 'integer',
      description: 'list 最多返回条目数，默认 1000',
      required: false
    }
  ],
  run(args, ctx) {
    return runShellFile(args, ctx.workspace)
  }
}
