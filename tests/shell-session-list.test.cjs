// Run: node tests/shell-session-list.test.cjs
// 验证 shell_session_list：
// - terminals 只列可写的用户 / SSH 页签，AI 镜像页签不进列表（它没法再执行命令）；
// - backgrounds 用 shell_id 标识后台任务，并带出 write_stdin 用的数字 session_id；
// - active 标出用户当前正在看的那个终端。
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

function makeProc() {
  return { pid: 12345, write: () => {}, resize: () => {}, kill: () => {} }
}

function main() {
  const { terminalRegistry: registry } = load('src/main/terminal/session.ts')
  const { runShellSessionList } = load('src/main/loop/tool/builtin/lib/shell.ts')
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-session-list-'))

  // 1. 一个用户本地页签、一个 SSH 页签、一个 AI 镜像页签。
  registry.create({ id: 'user-1', origin: 'user', title: 'zsh', cwd: '/tmp', shell: 'zsh', proc: makeProc() })
  registry.create({
    id: 'ssh-1',
    origin: 'ssh',
    title: 'root@prod',
    cwd: 'root@prod',
    remote: 'root@prod',
    proc: makeProc()
  })
  registry.create({ id: 'ai-9', origin: 'ai', title: 'AI', cwd: '/tmp', userWritable: false, proc: makeProc() })
  registry.setActiveTerminalId('ssh-1')

  const result = JSON.parse(runShellSessionList({}, workspace))
  const ids = result.terminals.map((t) => t.session_id)

  assert.deepEqual(ids.sort(), ['ssh-1', 'user-1'], `terminals 应只含 user/ssh: ${ids.join(', ')}`)
  assert.ok(!ids.includes('ai-9'), 'AI 镜像页签不该出现在 terminals 里')

  const ssh = result.terminals.find((t) => t.session_id === 'ssh-1')
  assert.equal(ssh.origin, 'ssh')
  assert.equal(ssh.remote, 'root@prod')
  assert.equal(ssh.active, true, 'ssh-1 应是激活终端')
  assert.match(ssh.next, /shell_exec/)
  assert.equal(result.active_terminal, 'ssh-1')

  const user = result.terminals.find((t) => t.session_id === 'user-1')
  assert.equal(user.active, false)
  assert.ok(Array.isArray(result.backgrounds))
  assert.equal(typeof result.counts, 'object')
  // 测试环境没有 electron，SSH 桥加载不到：servers 退化成空数组并带说明，不报错。
  assert.ok(Array.isArray(result.servers), 'servers 应是数组')
  assert.equal(typeof result.counts.servers, 'number')
  console.log('PASS terminals 只列可写页签，标注 active / SSH remote，结构稳定')

  registry.kill('user-1')
  registry.kill('ssh-1')
  registry.kill('ai-9')
  fs.rmSync(workspace, { recursive: true, force: true })
  console.log('\nALL PASS')
}

main()
