// Run: node tests/terminal-registry.test.cjs
// 验证统一终端注册表 + shell_exec 的 session_id 模式：
// user / ai / ssh 三种 origin 一套会话逻辑、激活终端解析、
// userWritable 只拦用户键盘不拦 AI 工具、在已有终端里执行并取回输出。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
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

const { terminalRegistry: registry } = load('src/main/terminal/session.ts')
const { runShellExec, normalizeTtyOutput } = load('src/main/loop/tool/builtin/lib/shell.ts')
const { resolveTerminalTarget: resolveTarget } = load(
  'src/main/loop/tool/builtin/lib/terminalTarget.ts'
)

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-terminal-exec-'))
const events = []

function makeProc(id, onWrite) {
  return {
    pid: 12345,
    write: (data) => {
      events.push({ type: 'write', id, data })
      if (onWrite) onWrite(data)
    },
    resize: () => {},
    kill: () => events.push({ type: 'kill', id })
  }
}

/**
 * 模拟一个交互式 shell：收到普通按键回显输出，收到带结束标记的命令
 * 就回一段结果 + 「<marker>:0」，让 shell_exec 的轮询能判定命令结束。
 */
function respondingProc(id, reply) {
  return makeProc(id, (data) => {
    const marker = /__EVERYCODE_[0-9a-f]+__/.exec(data)
    if (marker) registry.ingest(id, `${reply}\r\n${marker[0]}:0\r\n`)
    else registry.ingest(id, 'partial-output\r\n')
  })
}

function lastWrite(id) {
  return events.filter((event) => event.type === 'write' && event.id === id).at(-1)
}

async function main() {
  // 1. user 会话：创建、读尾巴、ANSI 归一化
  registry.create({
    id: 'user-1',
    origin: 'user',
    title: 'zsh',
    cwd: '/tmp',
    shell: 'zsh',
    ownerId: 7,
    proc: respondingProc('user-1', 'hello')
  })
  registry.ingest('user-1', 'hello\u001b[31mred\u001b[0m world\r\n')
  const tail = normalizeTtyOutput(registry.readTail('user-1', 4000))
  assert.match(tail, /hello.*world/)
  assert.ok(!tail.includes(String.fromCharCode(27)), 'ANSI 应被剥掉')
  console.log('PASS user 会话读尾巴 + ANSI 归一化')

  // 2. shell_exec 在已有终端里执行：输出可见、退出码取回
  const execResult = JSON.parse(
    await runShellExec({ command: 'echo hello', session_id: 'user-1' }, workspace)
  )
  assert.equal(execResult.exit_code, 0)
  assert.equal(execResult.origin, 'user')
  assert.equal(execResult.terminal, 'zsh')
  assert.match(execResult.output, /hello/)
  const written = lastWrite('user-1').data
  assert.match(written, /echo hello/)
  assert.match(written, /__EVERYCODE_[0-9a-f]+__/, '应写入结束标记')
  console.log('PASS shell_exec 在已有终端执行并取回输出')

  // 3. userWritable 只拦用户键盘，不拦 AI 工具；AI 页签不能执行新命令
  registry.write('user-1', 'ls\r', 'user')
  const aiMirror = registry.create({
    id: 'ai-1',
    origin: 'ai',
    title: 'AI',
    cwd: '/tmp',
    userWritable: false,
    proc: makeProc('ai-1')
  })
  assert.equal(aiMirror.userWritable, false)
  assert.throws(() => registry.write('ai-1', 'x', 'user'), /只读/, '用户键盘应被拒')
  registry.write('ai-1', 'x', 'ai')
  await assert.rejects(
    () => runShellExec({ command: 'echo x', session_id: 'ai-1' }, workspace),
    /AI 页签/
  )
  console.log('PASS userWritable 只拦用户键盘；AI 页签拒绝二次执行')

  // 4. raw 模式：原始按键原样写入，安静后返回
  const rawResult = JSON.parse(
    await runShellExec(
      { command: '\u0003', session_id: 'user-1', raw: true, timeout: 2000 },
      workspace
    )
  )
  assert.equal(rawResult.raw, true)
  assert.match(rawResult.output, /partial-output/)
  assert.equal(lastWrite('user-1').data, '\u0003', 'raw 按键不应追加标记')
  console.log('PASS raw 模式原样写入并取回输出')

  // 5. 激活终端：'active' 跟随用户当前页签；省略 session_id 不沿用任何终端
  registry.setActiveTerminalId('user-1')
  // 省略 session_id 一律返回 null（调用方新建本机终端），不看激活页签也不看历史
  assert.equal(resolveTarget({}), null)
  assert.deepEqual(resolveTarget({ session_id: 'active' }), { id: 'user-1' })
  assert.deepEqual(resolveTarget({ session_id: ' user-1 ' }), { id: 'user-1' })
  // 显式 id / active 都不改变「省略 = 新建」的语义（没有隐式记忆）
  assert.equal(resolveTarget({}), null)
  // "new" 强制新建
  assert.equal(resolveTarget({ session_id: 'new' }), null)
  const activeResult = JSON.parse(
    await runShellExec({ command: 'echo active', session_id: 'active' }, workspace)
  )
  assert.equal(activeResult.session_id, 'user-1')
  assert.equal(activeResult.exit_code, 0)

  registry.setActiveTerminalId(null)
  assert.throws(
    () => resolveTarget({ session_id: 'active' }),
    /没有激活的终端页签.*user-1/,
    '应列出可用会话'
  )
  assert.throws(() => resolveTarget({ session_id: '' }), /非空/)
  await assert.rejects(() => runShellExec({ command: 'echo x', session_id: '' }, workspace), /非空/)
  console.log('PASS 激活终端上报与 session_id 解析')

  // 6. 连续性只靠模型显式传 session_id：省略 session_id 不会沿用上次的终端
  registry.create({
    id: 'mem-1',
    origin: 'user',
    title: 'zsh mem',
    cwd: '/tmp',
    shell: 'zsh',
    ownerId: 7,
    proc: respondingProc('mem-1', 'mem-output')
  })
  const memFirst = JSON.parse(
    await runShellExec({ command: 'echo one', session_id: 'mem-1' }, workspace)
  )
  assert.equal(memFirst.session_id, 'mem-1')
  assert.equal(memFirst.reused_session, undefined, '结果不再有 reused_session 标记')
  // 模型显式传同一个 id：接着在同一个终端里跑
  const memSecond = JSON.parse(
    await runShellExec({ command: 'echo two', session_id: 'mem-1' }, workspace)
  )
  assert.equal(memSecond.session_id, 'mem-1')
  assert.equal(lastWrite('mem-1').data.includes('echo two'), true)
  // 省略 session_id：不再沿用（新起本机终端，AI 镜像页签 origin=ai）
  const before = registry.listAll().filter((info) => info.origin === 'ai').length
  const memThird = JSON.parse(await runShellExec({ command: 'echo three' }, workspace))
  assert.notEqual(memThird.session_id, 'mem-1', '省略 session_id 不应沿用上次的终端')
  assert.equal(lastWrite('mem-1').data.includes('echo three'), false)
  const after = registry.listAll().filter((info) => info.origin === 'ai').length
  assert.ok(after >= before, '省略时应新建 AI 会话')
  console.log('PASS 连续性只靠显式 session_id，省略时不串到上次的终端')

  // 7. ssh 会话：kind/remote，退出即删
  const ssh = registry.create({
    id: 'ssh-1',
    origin: 'ssh',
    title: 'root@prod',
    cwd: 'root@prod',
    remote: 'root@prod',
    proc: makeProc('ssh-1')
  })
  const sshInfo = registry.listAll().find((info) => info.id === ssh.id)
  assert.equal(sshInfo.kind, 'ssh')
  assert.equal(sshInfo.remote, 'root@prod')
  assert.equal(sshInfo.readonly, undefined, 'ssh 页签可写')
  registry.markExit('ssh-1', 0)
  assert.equal(registry.get('ssh-1'), null, 'ssh 退出后记录即删')
  console.log('PASS ssh 会话信息与退出即删')

  // 8. 超时：不杀终端，返回当前快照
  registry.create({
    id: 'silent-1',
    origin: 'user',
    title: 'zsh 2',
    cwd: '/tmp',
    shell: 'zsh',
    ownerId: 7,
    proc: makeProc('silent-1')
  })
  const timeoutResult = JSON.parse(
    await runShellExec({ command: 'sleep 100', session_id: 'silent-1', timeout: 150 }, workspace)
  )
  assert.equal(timeoutResult.timed_out, true)
  assert.match(timeoutResult.note, /Ctrl\+C/)
  assert.notEqual(registry.get('silent-1'), null, '超时不应杀掉用户终端')
  await assert.rejects(
    () =>
      runShellExec({ command: 'x', session_id: 'silent-1', run_in_background: true }, workspace),
    /run_in_background/
  )
  console.log('PASS 超时返回快照且不杀终端；session_id 模式拒绝后台参数')

  // 8. AI 会话退出后记录保留（attach 仍可读），清理由 shell.ts 负责
  registry.markExit('ai-1', 0)
  assert.notEqual(registry.get('ai-1'), null, 'ai 记录保留')
  assert.equal(registry.get('ai-1').alive, false)
  console.log('PASS ai 会话退出后仍可读历史')

  registry.kill('user-1')
  registry.kill('silent-1')
  registry.kill('ai-1')
  fs.rmSync(workspace, { recursive: true, force: true })

  console.log('\nALL PASS')
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
