/**
 * 后台任务 / 前台会话工具目录隔离 —— 回归测试。
 *
 * 运行：node tests/tool-workspace-isolation.mjs
 *
 * 覆盖：
 * 1. tool_call 帧带 metadata.workspace 时，read / write / shell_exec 都只作用于该目录；
 * 2. 两个目录 A/B 交错调用时不串目录，且不修改、不依赖全局工作目录；
 * 3. 帧上没有 workspace（旧服务端）时回退到全局工作目录；
 * 4. 技能的 metadata.folder 仍只表示技能目录，不被当成工具 cwd。
 *
 * 不触碰真实 userData、真实 ~/.every-buddy：EVERYCODE_HOME 与 Electron userData
 * 都指向临时目录。用 Vite SSR 管线加载 main 进程 TS 模块，electron 用本地替身。
 */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withMainModules } from './support/load-main.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'everycode-ws-'))
  const dirs = {
    a: join(root, 'project-a'),
    b: join(root, 'project-b'),
    global: join(root, 'global-cwd'),
    skill: join(root, 'skill-dir'),
    home: join(root, 'home'),
    appData: join(root, 'app-data')
  }
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true })
  await writeFile(join(dirs.skill, 'SKILL.md'), '# 技能正文\n', 'utf8')

  process.env.EVERYCODE_HOME = join(root, 'everycode-home')
  process.env.EVERYCODE_TEST_USERDATA = dirs.appData
  process.env.EVERYCODE_TEST_HOME = dirs.home
  process.env.EVERYCODE_TEST_APP_PATH = repo
  process.chdir(repo)

  try {
    await withMainModules(
      {
        dispatch: '/src/main/loop/agent/dispatch.ts',
        tool: '/src/main/loop/tool/index.ts',
        workspace: '/src/main/loop/agent/workspace.ts',
        shared: '/src/shared/loop.ts'
      },
      async ({ dispatch, tool, workspace, shared }) => {
        const { LoopType } = shared
        const call = (workspacePath, name, args) =>
          dispatch.dispatch({
            type: LoopType.toolCall,
            id: 'call',
            metadata: {
              name,
              agentId: 'agent',
              ...(workspacePath ? { workspace: workspacePath } : {})
            },
            payload: args
          })

        check(
          '内置包工具已加载（read/write/shell_exec）',
          ['read', 'write', 'shell_exec'].every((name) => tool.listTools().includes(name))
        )

        // 全局目录故意设为第三个目录：工具若依赖全局切换就会写到这里。
        workspace.setWorkspace(dirs.global)
        check('全局工作目录初始为 global', workspace.getWorkspace() === resolve(dirs.global))

        // --- 交错调用 A/B：write → write → read → read → shell → shell ---
        let res = await call(dirs.a, 'write', { path: 'a.txt', content: 'from-a' })
        check('write A 成功', !res.error, res.error)
        res = await call(dirs.b, 'write', { path: 'b.txt', content: 'from-b' })
        check('write B 成功', !res.error, res.error)

        res = await call(dirs.a, 'read', { path: 'a.txt' })
        check('read A 读到 A 的文件', !res.error && res.data === 'from-a', res.error || res.data)
        res = await call(dirs.b, 'read', { path: 'b.txt' })
        check('read B 读到 B 的文件', !res.error && res.data === 'from-b', res.error || res.data)

        const shellScript = 'require("fs").writeFileSync("shell.txt", process.cwd())'
        res = await call(dirs.a, 'shell_exec', {
          command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(shellScript)}`,
          timeout: 10
        })
        check('shell_exec A 成功', !res.error, res.error)
        res = await call(dirs.b, 'shell_exec', {
          command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(shellScript)}`,
          timeout: 10
        })
        check('shell_exec B 成功', !res.error, res.error)

        // --- A/B 之间没有串目录 ---
        check(
          'A/a.txt 内容正确',
          existsSync(join(dirs.a, 'a.txt')) &&
            (await readFile(join(dirs.a, 'a.txt'), 'utf8')) === 'from-a'
        )
        check(
          'B/b.txt 内容正确',
          existsSync(join(dirs.b, 'b.txt')) &&
            (await readFile(join(dirs.b, 'b.txt'), 'utf8')) === 'from-b'
        )
        check('A 目录没有 B 的产物', !existsSync(join(dirs.a, 'b.txt')))
        check('B 目录没有 A 的产物', !existsSync(join(dirs.b, 'a.txt')))
        check(
          'A/shell.txt 指向 A',
          existsSync(join(dirs.a, 'shell.txt')) &&
            realpathSync((await readFile(join(dirs.a, 'shell.txt'), 'utf8')).trim()) ===
              realpathSync(dirs.a)
        )
        check(
          'B/shell.txt 指向 B',
          existsSync(join(dirs.b, 'shell.txt')) &&
            realpathSync((await readFile(join(dirs.b, 'shell.txt'), 'utf8')).trim()) ===
              realpathSync(dirs.b)
        )

        // --- 全局目录既没被写入，也没被切换 ---
        const globalFiles = readdirSync(dirs.global).join(',')
        check('global 目录保持为空', globalFiles === '', globalFiles)
        check('工具调用后全局工作目录未改变', workspace.getWorkspace() === resolve(dirs.global))

        // --- 相对路径按帧上的目录解析 ---
        res = await call(dirs.a, 'write', { path: 'sub/rel.txt', content: 'rel-a' })
        check(
          '相对路径落在帧指定目录',
          !res.error &&
            existsSync(join(dirs.a, 'sub', 'rel.txt')) &&
            !existsSync(join(dirs.global, 'sub', 'rel.txt')),
          res.error
        )

        // --- 旧服务端：没有 metadata.workspace，回退全局目录 ---
        res = await call('', 'write', { path: 'legacy.txt', content: 'legacy' })
        check(
          '缺少 workspace 时回退全局目录',
          !res.error && existsSync(join(dirs.global, 'legacy.txt')),
          res.error
        )
        check(
          '缺少 workspace 时不写到 A/B',
          !existsSync(join(dirs.a, 'legacy.txt')) && !existsSync(join(dirs.b, 'legacy.txt'))
        )

        // --- 技能 folder 仍是技能目录，不覆盖工具 cwd ---
        res = await dispatch.dispatch({
          type: LoopType.skillCall,
          id: 'skill',
          metadata: { name: 'demo', folder: dirs.skill, workspace: dirs.b },
          payload: { file: 'SKILL.md' }
        })
        check(
          'skill_call 按 folder 读技能正文',
          !res.error && res.data.includes('技能正文'),
          res.error || res.data
        )

        // --- 并发交错：每次调用各自带目录 ---
        const burst = await Promise.all([
          call(dirs.a, 'write', { path: 'burst.txt', content: 'burst-a' }),
          call(dirs.b, 'write', { path: 'burst.txt', content: 'burst-b' }),
          call(dirs.a, 'read', { path: 'burst.txt' }),
          call(dirs.b, 'read', { path: 'burst.txt' })
        ])
        check(
          '并发调用各写各的目录',
          !burst.some((item) => item.error) &&
            (await readFile(join(dirs.a, 'burst.txt'), 'utf8')) === 'burst-a' &&
            (await readFile(join(dirs.b, 'burst.txt'), 'utf8')) === 'burst-b',
          burst
            .map((item) => item.error)
            .filter(Boolean)
            .join('; ')
        )
        check(
          '并发读取不串内容',
          burst[2].data === 'burst-a' && burst[3].data === 'burst-b',
          `${burst[2].data} / ${burst[3].data}`
        )

        // 工具抛错时不能泄漏全局切换（保持原样，后续调用仍按帧目录）。
        res = await call(dirs.a, 'read', { path: 'missing-file.txt' })
        check('工具异常带 error 返回', Boolean(res.error))
        res = await call(dirs.b, 'read', { path: 'b.txt' })
        check(
          '异常后全局目录与 B 目录仍正确',
          !res.error && res.data === 'from-b' && workspace.getWorkspace() === resolve(dirs.global)
        )
      }
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    for (const item of failed) console.error(`FAILED: ${item.name} ${item.detail || ''}`)
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
