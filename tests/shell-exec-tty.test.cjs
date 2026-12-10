// Run: node tests/shell-exec-tty.test.cjs
// 验证 shell_exec 对齐 WorkBuddy Bash 语义后的行为：
// 默认 pty、run_in_background 后台任务、前台超时自动转后台、bash_output / kill_shell、
// ANSI 清洗、退出码、交互输入、&/nohup 不再硬拒、后台配额、
// 前台超限输出落盘、后台输出边跑边落盘（filter 扫全文）。
const assert = require('node:assert/strict')
const { execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')

const repo = path.resolve(__dirname, '..')
const modules = new Map()

function load(file) {
  file = path.resolve(repo, file)
  if (modules.has(file)) return modules.get(file).exports
  const module = { exports: {} }
  modules.set(file, module)
  const localRequire = createRequire(file)
  const requireModule = (name) => {
    if (!name.startsWith('.')) return localRequire(name)
    const base = path.resolve(path.dirname(file), name)
    const target = fs.existsSync(`${base}.ts`) ? `${base}.ts` : path.join(base, 'index.ts')
    return load(target)
  }
  const source = fs
    .readFileSync(file, 'utf8')
    .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(file).href))
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  }).outputText
  new Function('require', 'module', 'exports', compiled)(requireModule, module, module.exports)
  return module.exports
}

const shellLib = load('src/main/loop/tool/builtin/lib/shell.ts')
const shellExec = shellLib.runShellExec
const writeStdin = shellLib.runWriteStdin
const bashOutput = shellLib.runBashOutput
const killShell = shellLib.runKillShell

const workspace = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'everycode-shell-'))
fs.mkdirSync(path.join(workspace, 'sub'), { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  // 1. 默认就是 pty，模型不需要（也没有）tty 参数
  const byDefault = JSON.parse(await shellExec({ command: 'echo hi' }, workspace))
  assert.equal(byDefault.tty, true, '默认应为终端模式')
  assert.equal(byDefault.exit_code, 0)
  assert.match(byDefault.output, /hi/)
  console.log('PASS 默认走终端模式')

  // 2. 子进程真的看到 isatty
  const isTty = JSON.parse(
    await shellExec({ command: 'test -t 1 && echo IS_TTY || echo NOT_TTY' }, workspace)
  )
  assert.match(isTty.output, /IS_TTY/)
  console.log('PASS 子进程 isatty 为真')

  // 3. ANSI 被剥掉
  const color = JSON.parse(
    await shellExec({ command: "printf '\\033[31mred\\033[0m\\n'" }, workspace)
  )
  assert.equal(color.output, 'red\n', `应剥掉 ANSI，实际：${JSON.stringify(color.output)}`)
  console.log('PASS 输出已剥离 ANSI 控制符')

  // 3.1 颜色开关只对「模型读到的内容」剥，pty 本身必须允许彩色输出：
  // 后台会话会镜像成前端终端页签，NO_COLOR 一开页签就是一片灰。
  const colorEnv = JSON.parse(
    await shellExec(
      { command: 'printf "%s|%s|%s" "${COLORTERM-unset}" "${NO_COLOR-unset}" "${CLICOLOR-unset}"' },
      workspace
    )
  )
  assert.equal(
    colorEnv.output,
    'truecolor|unset|1',
    `pty 环境应允许彩色：${JSON.stringify(colorEnv.output)}`
  )
  console.log('PASS pty 打开颜色（前端镜像页签有色彩）')

  // 4. 退出码透传
  const failed = JSON.parse(await shellExec({ command: 'false' }, workspace))
  assert.equal(failed.exit_code, 1)
  console.log('PASS 退出码透传')

  // 5. 工作目录
  const pwd = JSON.parse(await shellExec({ command: 'pwd', cwd: 'sub' }, workspace))
  assert.equal(fs.realpathSync(pwd.output.trim()), fs.realpathSync(path.join(workspace, 'sub')))
  console.log('PASS 工作目录生效')

  // 6. & / nohup 不再被硬拒（只在描述里引导，交给 run_in_background）
  const andChain = JSON.parse(await shellExec({ command: 'echo a && echo b' }, workspace))
  assert.match(andChain.output, /b/, '&& 应正常执行')
  const nohup = JSON.parse(
    await shellExec({ command: 'nohup echo NOHUP_OK > nohup.out 2>/dev/null' }, workspace)
  )
  assert.equal(nohup.exit_code, 0, 'nohup 不应再抛错')
  assert.match(fs.readFileSync(path.join(workspace, 'nohup.out'), 'utf8'), /NOHUP_OK/)
  console.log('PASS &/nohup 不再硬拒')

  // 7. 显式后台：立即返回 task_id，随后能读到输出、能结束
  const bg = JSON.parse(
    await shellExec(
      {
        command: 'echo STARTED; sleep 1; echo FINISHED',
        run_in_background: true,
        description: '后台演示'
      },
      workspace
    )
  )
  assert.match(bg.task_id, /^bash_\d+$/, `应返回后台 id：${JSON.stringify(bg)}`)
  assert.equal(bg.status, 'running')
  assert.ok(bg.session_id, '后台任务也要保留 session_id，供 write_stdin 中断')
  console.log('PASS run_in_background 立即返回 task_id')

  await sleep(1600)
  const got = JSON.parse(bashOutput({ shell_id: bg.task_id }, workspace))
  assert.equal(got.status, 'completed', `应已完成：${JSON.stringify(got)}`)
  assert.match(got.output, /FINISHED/, '应读到完整输出')
  assert.equal(got.exit_code, 0)
  console.log('PASS bash_output 读到后台最终输出')

  // 8. 结束后 kill_shell 不重复杀
  const killed = JSON.parse(await killShell({ shell_id: bg.task_id }, workspace))
  assert.equal(killed.status, 'completed')
  console.log('PASS kill_shell 对已结束任务直接返回状态')

  // 9. 前台超时自动转后台（sleep 除外）
  const slow = JSON.parse(
    await shellExec(
      {
        command: 'for i in 1 2 3; do echo TICK$i; sleep 1; done; echo TICKS_DONE',
        timeout: 1200
      },
      workspace
    )
  )
  assert.equal(slow.background, true, `超时应转后台：${JSON.stringify(slow)}`)
  assert.equal(slow.reason, 'timeout')
  assert.match(slow.task_id, /^bash_\d+$/)
  assert.match(slow.output, /TICK/, '转后台时应带上已收到的输出')
  console.log('PASS 前台超时自动转后台（保留输出与进程）')

  await sleep(2500)
  const slowOut = JSON.parse(bashOutput({ shell_id: slow.task_id }, workspace))
  assert.match(slowOut.output, /TICKS_DONE/, '后台应继续跑完')
  assert.ok(['completed', 'running'].includes(slowOut.status))
  await killShell({ shell_id: slow.task_id }, workspace)

  // 10. sleep 不会被转后台：老老实实超时杀掉
  const killedSleep = JSON.parse(await shellExec({ command: 'sleep 5', timeout: 800 }, workspace))
  assert.equal(killedSleep.timed_out, true, `sleep 应被终止：${JSON.stringify(killedSleep)}`)
  assert.equal(killedSleep.exit_code, -1)
  assert.ok(killedSleep.wall_time_ms < 3000, `不该真等 5 秒：${killedSleep.wall_time_ms}ms`)
  console.log('PASS sleep 前台超时按超时终止')

  // 11. kill_shell 真能收掉整棵进程树：后台起个 http 服务，杀掉后端口释放
  const server = JSON.parse(
    await shellExec(
      {
        command: "node -e \"require('http').createServer((q,s)=>s.end('PORT_OK')).listen(8123)\"",
        run_in_background: true,
        description: '测试服务'
      },
      workspace
    )
  )
  await sleep(700)
  let reachable = false
  try {
    const res = await fetch('http://127.0.0.1:8123/')
    reachable = (await res.text()).includes('PORT_OK')
  } catch {
    reachable = false
  }
  assert.ok(reachable, '后台服务应可访问')
  const killedServer = JSON.parse(await killShell({ shell_id: server.task_id }, workspace))
  assert.equal(killedServer.status, 'killed')
  await sleep(500)
  let stillReachable = false
  try {
    await fetch('http://127.0.0.1:8123/')
    stillReachable = true
  } catch {
    stillReachable = false
  }
  assert.equal(stillReachable, false, 'kill_shell 后端口应释放（整棵进程树被带走）')
  console.log('PASS kill_shell 结束整棵进程树，端口释放')

  // 12. 交互输入：后台会话仍可用 write_stdin 喂 stdin
  const interactive = JSON.parse(
    await shellExec({ command: 'read -r name; echo GOT:$name', run_in_background: true }, workspace)
  )
  const fed = JSON.parse(
    await writeStdin(
      { session_id: interactive.session_id, chars: 'hello\r', yield_time_ms: 1000 },
      workspace
    )
  )
  assert.match(fed.output, /GOT:hello/, `应收到 stdin：${JSON.stringify(fed.output)}`)
  console.log('PASS write_stdin 可驱动交互命令（Ctrl-C 中断同理）')

  // 13. 后台配额 6 个
  const many = []
  for (let i = 0; i < 6; i++) {
    many.push(
      JSON.parse(await shellExec({ command: 'sleep 30', run_in_background: true }, workspace))
    )
  }
  const overflow = JSON.parse(
    await shellExec({ command: 'sleep 30', run_in_background: true }, workspace)
  )
  assert.ok(overflow.error, `第 7 个应被配额挡住：${JSON.stringify(overflow)}`)
  assert.match(overflow.error, /上限/)
  for (const item of many) await killShell({ shell_id: item.task_id }, workspace)
  console.log('PASS 后台 shell 配额生效')

  // 14. 环境变量关掉后台能力：run_in_background 退化为前台
  process.env.EVERYCODE_SHELL_DISABLE_BACKGROUND_TASKS = '1'
  try {
    const fallback = JSON.parse(
      await shellExec({ command: 'echo FOREGROUND', run_in_background: true }, workspace)
    )
    assert.equal(fallback.exit_code, 0, `应退回前台并跑完：${JSON.stringify(fallback)}`)
    assert.match(fallback.output, /FOREGROUND/)
    assert.equal(fallback.task_id, undefined, '关掉后台后不应返回 task_id')
  } finally {
    delete process.env.EVERYCODE_SHELL_DISABLE_BACKGROUND_TASKS
  }
  console.log('PASS 关闭后台能力后退回前台执行')

  // 15. /ps 面板的数据源：只列 AI 起的会话，能读到 pid，也能从面板结束
  const live = JSON.parse(
    await shellExec(
      {
        command: 'for i in 1 2 3 4 5; do echo ALIVE$i; sleep 1; done',
        run_in_background: true,
        description: '面板用'
      },
      workspace
    )
  )
  const panel = shellLib.listManagedProcesses()
  const row = panel.find((item) => item.sessionId === live.session_id)
  assert.ok(row, `面板应列出该会话：${JSON.stringify(panel)}`)
  assert.equal(row.pid > 0, true, '应有真实 pid')
  assert.equal(row.title, '面板用', '标题优先用 description')
  assert.equal(row.status, 'running')
  assert.equal(row.taskId, live.task_id)
  assert.equal(row.background, true)
  const panelKilled = await shellLib.killManagedProcess({ sessionId: live.session_id })
  assert.equal(panelKilled, true, '面板结束应成功')
  await sleep(300)
  assert.equal(
    shellLib.listManagedProcesses().some((item) => item.sessionId === live.session_id),
    false,
    '结束后应从列表消失'
  )
  console.log('PASS /ps 面板数据源与一键结束')

  // 15.1 shell 退出但子孙还在：& / detached 留下的游离进程（能继承 AI 标记）
  const detachedRun = JSON.parse(
    await shellExec(
      {
        command:
          "node -e \"require('child_process').spawn('sleep',['30'],{detached:true,stdio:'ignore'}).unref()\"",
        description: '游离演示',
        timeout: 3000
      },
      workspace
    )
  )
  assert.equal(detachedRun.exit_code, 0, `命令应正常结束：${JSON.stringify(detachedRun)}`)
  let orphan = null
  for (let i = 0; i < 6 && !orphan; i++) {
    await sleep(300)
    orphan = shellLib.listManagedProcesses().find((item) => item.kind === 'detached')
  }
  assert.ok(orphan, `应认领到脱离会话的进程：${JSON.stringify(shellLib.listManagedProcesses())}`)
  assert.equal(orphan.detached, true)
  assert.ok(orphan.tag, '残留组应带环境标记')
  // 真相源是 ps：detached spawn 出来的 sleep 自己当了组首领，所以它既是 pid 也是 pgid，
  // 「成员」数为 0 是正常的；只要这一行对应一个真实存在的 pid 即可。
  assert.ok(
    orphan.memberCount >= 1 || orphan.pid === orphan.pgid,
    `残留组应能对应真实进程：${JSON.stringify(orphan)}`
  )
  assert.equal(orphan.title, '游离演示')
  const orphanKilled = await shellLib.killManagedProcess({
    pgid: orphan.pgid,
    tag: orphan.tag
  })
  assert.equal(orphanKilled, true, '按 pgid + tag 结束应成功')
  await sleep(700)
  assert.equal(
    shellLib.listManagedProcesses().some((item) => item.tag === orphan.tag),
    false,
    '结束后带同一标记的进程都该消失'
  )
  console.log('PASS 游离进程可被认领并整组结束')

  // 15.2 用户在终端页签里手动起的进程（npm run dev 这类）也要进面板
  if (process.platform !== 'win32') {
    const sources = load('src/main/loop/tool/builtin/lib/processSources.ts')
    const pgid = Number(execSync(`ps -o pgid= -p ${process.pid}`, { encoding: 'utf8' }).trim())
    assert.ok(pgid > 1, `拿不到测试进程的进程组号：${pgid}`)
    sources.setTerminalGroupsProvider(() => [
      { pgid, title: 'zsh', cwd: workspace, startedAt: Date.now() - 60_000 }
    ])
    try {
      const list = shellLib.listManagedProcesses()
      const terminalRow = list.find((item) => item.origin === 'terminal')
      assert.ok(terminalRow, `终端页签应并入面板：${JSON.stringify(list)}`)
      assert.equal(terminalRow.pgid, pgid)
      assert.equal(terminalRow.sessionId, null, '终端页签没有 shell_exec 会话号')
      assert.equal(terminalRow.title, '终端 · zsh')
      assert.equal(terminalRow.status, 'running')
      assert.ok(terminalRow.memberCount >= 1, '应能读到组里的子进程')
    } finally {
      sources.setTerminalGroupsProvider(null)
    }
    assert.equal(
      shellLib.listManagedProcesses().some((item) => item.origin === 'terminal'),
      false,
      '撤掉登记后不应再有终端行'
    )
    console.log('PASS 终端页签进程并入面板')
  }

  // 15.3 主应用进程树兜底：没登记的进程组也能顺着 ppid 扫出来
  if (process.platform !== 'win32') {
    const { spawn } = require('node:child_process')
    const outsider = spawn('sleep', ['20'], { detached: true, stdio: 'ignore' })
    outsider.unref()
    await sleep(300)
    const treeRow = shellLib
      .listManagedProcesses()
      .find((item) => item.origin === 'app' && item.pgid === outsider.pid)
    assert.ok(
      treeRow,
      `主应用的后代组应出现在列表：${JSON.stringify(shellLib.listManagedProcesses())}`
    )
    assert.equal(treeRow.pid, outsider.pid, '组首领就是这个 setsid 出来的进程')
    assert.equal(treeRow.sessionId, null, '兜底行不带 shell_exec 会话号')
    assert.equal(treeRow.title, 'sleep 20')
    assert.equal(
      await shellLib.killManagedProcess({ pgid: outsider.pid }),
      true,
      '兜底行也应能结束'
    )
    await sleep(300)
    assert.equal(
      shellLib.listManagedProcesses().some((item) => item.pgid === outsider.pid),
      false,
      '结束后应从列表消失'
    )
    console.log('PASS 主应用后代进程组兜底扫描')
  }

  // 15.4 进程树：以主应用为根，pty 会话挂在树上，带 CPU / 内存
  const liveTree = JSON.parse(
    await shellExec(
      {
        command: 'for i in 1 2 3 4; do sleep 1; done',
        run_in_background: true,
        description: '树演示'
      },
      workspace
    )
  )
  await sleep(200)
  const tree = shellLib.managedProcessTree()
  assert.ok(tree.root, '进程树应以主应用为根')
  assert.equal(tree.root.pid, process.pid, '根节点就是本进程')
  const flat = []
  const walk = (node) => {
    flat.push(node)
    node.children.forEach(walk)
  }
  walk(tree.root)
  const shellNode = flat.find((node) => node.sessionId === liveTree.session_id)
  assert.ok(shellNode, `pty 会话应出现在树上：${JSON.stringify(flat.map((n) => n.pid))}`)
  assert.equal(shellNode.title, '树演示')
  assert.equal(shellNode.leader, true, 'pty 的 shell 自己是进程组首领')
  assert.equal(typeof shellNode.cpu, 'number')
  assert.ok(shellNode.memoryKb > 0, '应读到 rss')
  assert.ok(flat.length >= 2, '树里至少应有应用本身和这个 shell')
  await killShell({ shell_id: liveTree.task_id }, workspace)
  console.log('PASS 进程树按 ppid 展开')

  // 15.5 树上单杀：叶子节点只杀自己，不动整组
  if (process.platform !== 'win32') {
    const { spawn } = require('node:child_process')
    const leaf = spawn('sleep', ['20'], { stdio: 'ignore' })
    await sleep(200)
    const treeKill = shellLib.managedProcessTree()
    const flatKill = []
    const walkKill = (node) => {
      flatKill.push(node)
      node.children.forEach(walkKill)
    }
    walkKill(treeKill.root)
    const leafNode = flatKill.find((node) => node.pid === leaf.pid)
    assert.ok(leafNode, '普通子进程也应出现在树里')
    assert.equal(leafNode.leader, false, '子进程不是组首领')
    assert.equal(await shellLib.killManagedProcess({ pid: leaf.pid }), true, '单杀应成功')
    await sleep(300)
    const afterKill = shellLib.managedProcessTree()
    const flatAfter = []
    const walkAfter = (node) => {
      flatAfter.push(node)
      node.children.forEach(walkAfter)
    }
    walkAfter(afterKill.root)
    assert.equal(
      flatAfter.some((node) => node.pid === leaf.pid),
      false,
      '杀掉后应从树上消失'
    )
    leaf.kill('SIGKILL')
    console.log('PASS 树上节点按 pid 单杀')
  }

  // 16. 查不存在的后台 id 给友好提示，而不是抛错
  const missing = JSON.parse(bashOutput({ shell_id: 'bash_999999' }, workspace))
  assert.equal(missing.found, false)
  console.log('PASS 未知 shell_id 友好返回')

  // 17. 输出超限：全文落盘到系统临时目录，回绝对路径 + 首尾预览，不丢中段
  const huge = JSON.parse(await shellExec({ command: 'seq 1 20000' }, workspace))
  assert.ok(huge.output_path, `超限应落盘：${JSON.stringify(Object.keys(huge))}`)
  assert.equal(path.isAbsolute(huge.output_path), true, '应返回绝对路径')
  const tmpRoot = fs.realpathSync(require('node:os').tmpdir())
  assert.ok(
    fs.realpathSync(huge.output_path).startsWith(tmpRoot),
    `应落在系统临时目录下：${huge.output_path}`
  )
  // 文件名要能直接建在 Windows 上：不含冒号、斜杠、空格等字符
  assert.match(path.basename(huge.output_path), /^[A-Za-z0-9._-]+$/, '文件名应跨平台安全')
  const spilled = fs.readFileSync(huge.output_path, 'utf8')
  assert.equal(spilled.split('\n').filter(Boolean).length, 20000, '落盘内容应是没被截断的全文')
  assert.equal(huge.output_truncated, true)
  assert.ok(huge.output_bytes > 100_000, `应报全文体积：${huge.output_bytes}`)
  assert.ok(huge.output_lines >= 20000, `应报总行数：${huge.output_lines}`)
  assert.ok(huge.output.length <= 41_000, `预览本身要小于内联上限：${huge.output.length}`)
  assert.match(huge.output, /\b1\b/, '预览要保留开头')
  assert.match(huge.output, /20000/, '预览要保留末尾')
  assert.ok(huge.output.includes(huge.output_path), '省略标记里要给出文件路径，模型才知道去哪续看')
  fs.rmSync(huge.output_path, { force: true })
  console.log('PASS 超限输出落盘（临时目录 + 完整内容 + 路径提示）')

  const small = JSON.parse(await shellExec({ command: 'echo SMALL_OUTPUT' }, workspace))
  assert.equal(small.output_path, undefined, '未超限不应落盘')
  assert.equal(small.output_truncated, undefined)
  console.log('PASS 未超限不产生临时文件')

  // 18. 后台任务输出边跑边落盘：内存只有尾部，文件里是全文
  const streaming = JSON.parse(
    await shellExec(
      {
        command: 'seq 1 40000; sleep 2',
        run_in_background: true,
        description: '落盘演示'
      },
      workspace
    )
  )
  assert.ok(
    streaming.output_path,
    `后台应立即给 output_path：${JSON.stringify(Object.keys(streaming))}`
  )
  assert.equal(path.isAbsolute(streaming.output_path), true, '后台 output_path 应为绝对路径')
  assert.match(path.basename(streaming.output_path), /^[A-Za-z0-9._-]+$/, '文件名应跨平台安全')
  await sleep(700)
  const midRun = JSON.parse(bashOutput({ shell_id: streaming.task_id }, workspace))
  assert.equal(midRun.output_path, streaming.output_path, '路径要稳定，运行中途也是同一个文件')
  assert.ok(fs.existsSync(midRun.output_path), '运行中途文件应已存在')
  assert.ok(
    fs.statSync(midRun.output_path).size > 150_000,
    `中途文件里就应有完整字节：${fs.statSync(midRun.output_path).size}`
  )
  await sleep(2200)
  const done = JSON.parse(bashOutput({ shell_id: streaming.task_id }, workspace))
  assert.equal(done.status, 'completed')
  assert.ok(done.output_bytes > 200_000, `应报全文体积：${done.output_bytes}`)
  const spilledLines = fs.readFileSync(done.output_path, 'utf8').split('\n').filter(Boolean).length
  assert.equal(spilledLines, 40000, '文件里应是完整 40000 行，不受内存 100k 窗口影响')
  assert.ok(done.output.length <= 101_000, `内存窗口仍只回尾部：${done.output.length}`)
  assert.equal(done.output_truncated, true)
  // 被内存窗口裁掉的中段，filter 应扫全文捞出来
  const filtered = JSON.parse(
    bashOutput({ shell_id: streaming.task_id, filter: '^12345$' }, workspace)
  )
  assert.equal(filtered.filter_scope, 'file', '文件不大时 filter 应扫全文而不是窗口')
  assert.match(filtered.output, /12345/)
  fs.rmSync(done.output_path, { force: true })
  console.log('PASS 后台输出边跑边落盘，filter 可查全文')

  // 19. kill_shell 之后全文文件仍然保留
  const willKill = JSON.parse(
    await shellExec(
      { command: 'seq 1 30000; sleep 30', run_in_background: true, description: '结束演示' },
      workspace
    )
  )
  await sleep(600)
  const killedBg = JSON.parse(await killShell({ shell_id: willKill.task_id }, workspace))
  assert.equal(killedBg.status, 'killed')
  assert.ok(killedBg.output_path, 'kill 后仍要给出全文文件路径')
  const afterKillLines = fs
    .readFileSync(killedBg.output_path, 'utf8')
    .split('\n')
    .filter(Boolean).length
  assert.ok(
    afterKillLines >= 29_000 && afterKillLines <= 30_000,
    `kill 后文件应保留已产出的输出：${afterKillLines}`
  )
  fs.rmSync(killedBg.output_path, { force: true })
  console.log('PASS kill_shell 后完整输出文件仍在')

  console.log('\nALL PASS')
}

main().then(
  () => {
    fs.rmSync(workspace, { recursive: true, force: true })
    process.exit(0)
  },
  (err) => {
    console.error(err)
    fs.rmSync(workspace, { recursive: true, force: true })
    process.exit(1)
  }
)
