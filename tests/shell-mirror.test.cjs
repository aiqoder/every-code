// Run: node tests/shell-mirror.test.cjs
// 验证 shell_exec 的 AI 页签可见性：tty 会话运行即登记只读 AI 页签（origin=ai），
// 输出实时进回放缓冲；命令结束后页签停留 AI_MIRROR_RETENTION_MS 再自动撤掉。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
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
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', compiled)
  fn(module.exports, requireModule, module, file, path.dirname(file))
  return module.exports
}

// 没有 node-pty 时 shell_exec 会退回管道模式（不登记页签），本测试只覆盖 pty 路径
try {
  require('node-pty')
} catch {
  console.log('SKIP: node-pty 不可用，shell_exec 将走管道模式，AI 页签可见性无法覆盖')
  process.exit(0)
}

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-mirror-test-'))
const { terminalRegistry } = load('src/main/terminal/session.ts')
const { runShellExec } = load('src/main/loop/tool/builtin/lib/shell.ts')

const aiSessions = () => terminalRegistry.listAll().filter((info) => info.origin === 'ai')

;(async () => {
  const result = JSON.parse(
    await runShellExec({ command: 'echo __MIRROR_TEST__' }, workspace)
  )
  assert.equal(result.exit_code ?? 0, 0, `命令应成功：${JSON.stringify(result).slice(0, 300)}`)

  const mirrors = aiSessions()
  assert.equal(mirrors.length, 1, '命令结束后 AI 页签应仍在（停留期）')
  const mirror = mirrors[0]
  assert.equal(mirror.id.startsWith('ai-'), true, '镜像 id 应为 ai- 前缀')
  assert.equal(mirror.readonly, true, 'AI 页签应为只读')
  assert.equal(mirror.exited, true, 'AI 页签应标记已退出')
  const replay = terminalRegistry.replayForTest(mirror.id)
  assert.ok(replay.includes('__MIRROR_TEST__'), '回放缓冲应包含命令输出')
  console.log('PASS 1: 运行即登记，输出进回放缓冲，结束后停留期可见')

  // 停留期（1.5s，留一瞥即可）过后自动撤掉
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  assert.equal(aiSessions().length, 0, '停留期结束后 AI 页签应被自动移除')
  console.log('PASS 2: 停留期结束自动撤掉')

  console.log('ALL PASS')
  fs.rmSync(workspace, { recursive: true, force: true })
  process.exit(0)
})().catch((err) => {
  console.error('FAIL:', err.message)
  process.exit(1)
})
